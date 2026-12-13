"""Verify CSV downloads against the paged HTTP API."""
import codecs
import csv
import io

import pytest

from keepstack import ingest

URL = "/api/assets/export.csv"


def download(client, **params):
    response = client.get(URL, params=params)
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/csv")
    assert "attachment" in response.headers["content-disposition"]
    assert response.content.startswith(codecs.BOM_UTF8)
    reader = csv.DictReader(io.StringIO(response.content.decode("utf-8-sig"), newline=""))
    assert reader.fieldnames == ["uuid", "title", "description", "filename",
                                 "media_type", "tags", "created_at"]
    return list(reader)


@pytest.mark.parametrize("sort", ["oldest", "newest"])
def test_export_matches_all_pages(catalog, sort):
    client, add = catalog
    tags = ("campaign", "approved")
    for i in range(205):
        add(title="Harbor " + "x" * 300, tags=tags, day=1 + i % 3)
    add(tags=tags, member=False)
    add(tags=tags, status="deleted")
    add(tags=tags, media="video")
    add(tags=tags + ("internal",))
    add(tags=tags, title="Mountain")
    add(tags=("approved",))
    add(tags=("campaign",))
    filters = dict(q="harbor", collection_id=1, tag="Approved", include_tags=["campaign"],
                   exclude_tags=["internal", "private"], media_type="image", sort=sort)
    expected = []
    for offset in range(0, 205, 50):
        page = client.get("/api/assets", params=dict(filters, limit=50, offset=offset)).json()
        assert page["total"] == 205
        expected.extend(item["uuid"] for item in page["items"])
    assert len(set(expected)) == 205
    rows = download(client, **filters, limit=50, offset=100)
    assert [row["uuid"] for row in rows] == expected
    assert all(row["tags"] == "approved|campaign" for row in rows)


def test_export_after_edits(catalog, monkeypatch):
    client, add = catalog
    monkeypatch.setattr(ingest, "reindex_embedding", lambda asset_id: None)
    add()
    original, = download(client)
    assert original["tags"] == original["description"] == ""
    path = "/api/assets/" + original["uuid"]
    changes = {"title": '港口, "日出"', "description": "第一行\r\n第二行,\n第三行"}
    assert client.patch(path, json=changes).is_success
    assert client.post(path + "/tags", json={"name": "Approved"}).is_success
    assert download(client, q="harbor") == []
    assert download(client, include_tags=["approved"]) == [
        dict(original, **changes, tags="approved")]
    assert client.delete(path + "/tags/approved").is_success
    assert download(client, include_tags=["approved"]) == []


def test_empty_export_has_header(catalog):
    client, _ = catalog
    assert download(client) == []


def test_export_requires_login(catalog):
    client, _ = catalog
    del client.headers["Authorization"]
    assert client.get(URL).status_code == 401
    assert client.get(URL, headers={"Authorization": "Bearer invalid"}).status_code == 401
