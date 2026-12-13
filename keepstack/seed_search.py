"""Generate a repeatable 70-asset search scenario with python -m keepstack.seed_search."""
import io
from uuid import NAMESPACE_URL, uuid5

from PIL import Image, ImageDraw

from . import ingest
from .audit import now_iso
from .db import init_db, transaction


def demo_file(number, title):
    if 41 <= number <= 45:
        return "txt", io.BytesIO(title.encode())
    image = Image.new("RGB", (640, 400), (45, 90 + number, 150))
    draw = ImageDraw.Draw(image)
    draw.ellipse((60 + number * 4, 55, 180 + number * 4, 175), fill="#ffd07a")
    draw.rectangle((0, 210, 640, 400), fill="#153751")
    draw.polygon([(260, 236), (428, 236), (408, 260), (280, 260)], fill="#f9ab75")
    draw.polygon([(340, 110), (340, 226), (260, 226)], fill="white")
    draw.text((30, 340), title, fill="white")
    data = io.BytesIO()
    image.save(data, "PNG")
    data.seek(0)
    return "png", data


def run():
    init_db()
    collections = []
    with transaction() as conn:
        for name in ("Harbor Campaign", "Harbor Archive"):
            uid = str(uuid5(NAMESPACE_URL, "keepstack:search-demo:" + name))
            conn.execute("INSERT OR IGNORE INTO collections (uuid, name, created_at) VALUES (?, ?, ?)",
                         (uid, name, now_iso()))
            collections.append(conn.execute("SELECT id FROM collections WHERE uuid=?", (uid,)).fetchone()[0])

    created = 0
    for number in range(1, 71):
        # 45 matches, 10 missing a tag, 5 internal, 5 other titles, 5 in the archive.
        subject = "Coast" if 61 <= number <= 65 else "Harbor"
        title = f"{subject} campaign {number:02d}"
        ext, data = demo_file(number, title)
        asset = ingest.ingest_stream(data, f"demo-{number:02d}.{ext}", title=title, run_ai=False)
        if asset.get("duplicate"):
            continue  # Never overwrite existing assets or edits on subsequent runs.
        tags = ["approved", "campaign"]
        if 46 <= number <= 50:
            tags.remove("campaign")
        elif 51 <= number <= 55:
            tags.remove("approved")
        elif 56 <= number <= 60:
            tags.append("internal")
        timestamp = f"2026-01-{(number - 1) // 7 + 1:02d}T12:00:00+00:00"
        description = f'港口素材, "样本 {number}"\nSearch demo'
        with transaction() as conn:
            conn.execute("UPDATE assets SET description=?, created_at=? WHERE id=?",
                         (description, timestamp, asset["id"]))
            ingest._set_tags(conn, asset["id"], [(tag, 1.0) for tag in tags], "manual")
            conn.execute("INSERT INTO collection_assets (collection_id, asset_id, added_at) VALUES (?, ?, ?)",
                         (collections[0 if number <= 65 else 1], asset["id"], now_iso()))
        ingest.reindex_fts(asset["id"])
        created += 1
    print(f"Created {created} demo assets. Search Harbor Campaign for harbor, +approved +campaign -internal.")


if __name__ == "__main__":
    run()
