"""Exercise the authenticated asset list against an isolated FTS5 catalog."""
import sqlite3
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from keepstack import app, db, ingest


@pytest.fixture
def catalog(monkeypatch):
    # TestClient dispatches sync routes to a worker thread.
    conn = sqlite3.connect(":memory:", check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.executescript(db.SCHEMA)
    monkeypatch.setattr(db, "_local", SimpleNamespace(conn=conn))
    monkeypatch.setattr(app, "optional_user", lambda request: {"id": 1, "role": "admin"})
    conn.execute("INSERT INTO collections (id, uuid, name, created_at) VALUES (1, 'c', 'Demo', '2026-01-01')")

    def add(title="Harbor", tags=(), member=True, media="image", status="active", day=1):
        created = f"2026-01-{day:02d}"
        aid = conn.execute(
            """INSERT INTO assets (uuid, sha256, filename, storage_key, title, media_type,
                                   status, created_at, updated_at)
               VALUES (hex(randomblob(16)), 'hash', 'file.jpg', 'key', ?, ?, ?, ?, ?)""",
            (title, media, status, created, created),
        ).lastrowid
        if member:
            conn.execute("INSERT INTO collection_assets (collection_id, asset_id) VALUES (1, ?)", (aid,))
        for tag in tags:
            conn.execute("INSERT OR IGNORE INTO tags (name) VALUES (?)", (tag,))
            conn.execute("INSERT INTO asset_tags (asset_id, tag_id) SELECT ?, id FROM tags WHERE name=?",
                         (aid, tag))
        ingest.reindex_fts(aid)
        return aid

    client = TestClient(app.app)
    try:
        yield client, add
    finally:
        client.close()
        conn.close()


def query(client, **params):
    response = client.get("/api/assets", params=params)
    assert response.status_code == 200, response.text
    data = response.json()
    return data["total"], [item["id"] for item in data["items"]]


def test_combined_filters(catalog):
    client, add = catalog
    both = ("approved", "campaign")
    match = add(tags=both)
    add(tags=("approved",))
    add(tags=("unapproved", "campaign"))
    add(tags=both + ("internal",))
    add(tags=both + ("private",))
    add(tags=both, media="video")
    add(tags=both, member=False)
    add(tags=both, status="deleted")
    add(tags=both, title="Mountain")
    assert query(client, q="harbor", collection_id=1, media_type="image",
                 include_tags=[" Approved ", "approved", "Campaign", ""],
                 exclude_tags=["internal", "PRIVATE"]) == (1, [match])


def test_legacy_tag_and_conflict(catalog):
    client, add = catalog
    match = add(tags=("approved",))
    add()
    assert query(client, tag="Approved") == (1, [match])
    assert query(client, tag="approved", exclude_tags=["APPROVED"]) == (0, [])
    assert query(client, collection_id=0) == (0, [])


@pytest.mark.parametrize("sort", ["oldest", "newest"])
def test_keyword_pages_with_ties(catalog, sort):
    client, add = catalog
    records = [(day, add(day=day)) for day in [2, 1, 3, 1, 1, 1, 2]]
    expected = [aid for _, aid in sorted(records, reverse=sort == "newest")]
    for offset in range(0, 9, 2):
        assert query(client, q="harbor", sort=sort, limit=2, offset=offset) == (
            len(expected), expected[offset:offset + 2])


def test_special_input_and_active_only(catalog):
    client, add = catalog
    match = add()
    add(status="deleted")
    assert query(client, q="   ", status="deleted") == (1, [match])
    assert query(client, q='!"()*') == (0, [])
    assert query(client, q='"harb"*') == (1, [match])


@pytest.mark.parametrize("params", [{"limit": 0}, {"limit": -1}, {"limit": 201},
                                    {"offset": -1}, {"offset": 2**63}])
def test_invalid_pagination(catalog, params):
    client, _ = catalog
    assert client.get("/api/assets", params=params).status_code == 422


def test_edits_refresh_index_and_filters(catalog, monkeypatch):
    client, add = catalog
    monkeypatch.setattr(ingest, "reindex_embedding", lambda asset_id: None)
    aid = add()
    uuid = db.get_conn().execute("SELECT uuid FROM assets WHERE id=?", (aid,)).fetchone()[0]
    path = f"/api/assets/{uuid}"
    assert client.patch(path, json={"title": "Mountain", "description": "Sunrise"}).is_success
    assert query(client, q="harbor") == (0, [])
    assert query(client, q="mountain sunrise") == (1, [aid])
    assert client.post(path + "/tags", json={"name": "Approved"}).is_success
    assert query(client, q="approved", include_tags=["approved"]) == (1, [aid])
    assert client.delete(path + "/tags/approved").is_success
    assert query(client, q="approved") == (0, [])
    assert query(client, include_tags=["approved"]) == (0, [])
