"""CSV downloads for the keyword asset library."""
import csv
import io
from collections.abc import Iterator
from contextlib import closing

from .db import get_conn
from .search import build_search_query

FIELDS = ("uuid", "title", "description", "filename", "media_type", "tags", "created_at")


def asset_csv(**filters) -> Iterator[str]:
    """Stream UTF-8 CSV with a BOM and alphabetically ordered, pipe-separated tags."""
    source, params, order = build_search_query(**filters)
    sql = f"""
        SELECT a.uuid, a.title, a.description, a.filename, a.media_type,
               (SELECT group_concat(name, '|') FROM (
                    SELECT t.name FROM asset_tags at JOIN tags t ON t.id = at.tag_id
                    WHERE at.asset_id = a.id ORDER BY t.name
               )) AS tags, a.created_at
        {source} ORDER BY {order}
    """
    buffer = io.StringIO(newline="")
    buffer.write("\ufeff")
    writer = csv.writer(buffer)
    writer.writerow(FIELDS)
    with closing(get_conn().execute(sql, params)) as rows:
        for row in rows:
            writer.writerow(row)
            if buffer.tell() >= 65536:
                yield buffer.getvalue()
                buffer.seek(0)
                buffer.truncate()
    if buffer.tell():
        yield buffer.getvalue()
