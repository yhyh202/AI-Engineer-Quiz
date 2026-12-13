"""Exercise the authenticated asset list against an isolated FTS5 catalog."""
import pytest

from keepstack import db, ingest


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


@pytest.mark.parametrize("endpoint", ["/api/assets", "/api/assets/export.csv"])
def test_out_of_range_collection(catalog, endpoint):
    client, _ = catalog
    assert client.get(endpoint, params={"collection_id": 2**63}).status_code == 422


@pytest.mark.parametrize("name", ["news/local", "..", "港口 & 航运"])
def test_remove_special_tag(catalog, name):
    client, add = catalog
    aid = add(tags=[name])
    uuid = db.get_conn().execute("SELECT uuid FROM assets WHERE id=?", (aid,)).fetchone()[0]
    assert query(client, include_tags=[name]) == (1, [aid])
    assert client.delete(f"/api/assets/{uuid}/tags", params={"name": name}).is_success
    assert query(client, include_tags=[name]) == (0, [])
