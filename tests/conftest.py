import sqlite3
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient


@pytest.fixture
def catalog(monkeypatch):
    from keepstack import app, db, ingest

    # TestClient dispatches sync routes to a worker thread.
    conn = sqlite3.connect(":memory:", check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.executescript(db.SCHEMA)
    monkeypatch.setattr(db, "_local", SimpleNamespace(conn=conn))
    monkeypatch.setattr(app.config, "secret_key", "test-only")
    conn.execute("""INSERT INTO users (id, username, password_hash, role, created_at)
                    VALUES (1, 'tester', 'unused', 'admin', '2026-01-01')""")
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

    client = TestClient(app.app, headers={"Authorization": "Bearer " + app.make_token(1, "admin")})
    try:
        yield client, add
    finally:
        client.close()
        conn.close()
