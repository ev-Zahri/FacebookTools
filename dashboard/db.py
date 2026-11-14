"""Local SQLite storage layer for Shopee Organic Empathy Caption Studio."""

from __future__ import annotations

import hashlib
import io
import json
import re
import secrets
import sqlite3
import string
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

try:
    from PIL import Image
    HAS_PIL = True
except ImportError:
    Image = None
    HAS_PIL = False

DASHBOARD_DIR = Path(__file__).resolve().parent
DATA_DIR = DASHBOARD_DIR / "data"
DB_PATH = DATA_DIR / "captions.db"
IMAGES_DIR = DATA_DIR / "images"
IMAGES_DIR.mkdir(parents=True, exist_ok=True)

NANOID_ALPHABET = string.ascii_letters + string.digits + "_-"


def generate_nanoid(size: int = 8) -> str:
    """Generate cryptographically secure NanoID string."""
    return "".join(secrets.choice(NANOID_ALPHABET) for _ in range(size))


def process_and_save_webp(
    image_input: bytes | Path | str,
    prefix: str = "",
    max_bytes: int = 204800,
) -> dict[str, Any]:
    """Convert image to .webp and compress iteratively until file size < max_bytes (200KB).

    If prefix is provided (e.g. product_id), filename is: {prefix}_{nanoid}.webp
    Otherwise filename is: {nanoid}.webp
    File is saved into IMAGES_DIR (dashboard/data/images).
    """
    IMAGES_DIR.mkdir(parents=True, exist_ok=True)
    nanoid_str = generate_nanoid(8)
    clean_prefix = str(prefix).rstrip("_").strip() if prefix else ""
    file_name = f"{clean_prefix}_{nanoid_str}.webp" if clean_prefix else f"{nanoid_str}.webp"
    dest_path = IMAGES_DIR / file_name

    if not HAS_PIL or Image is None:
        # Fallback if Pillow is not installed: save raw bytes / copy file directly
        if isinstance(image_input, (str, Path)):
            raw_bytes = Path(image_input).read_bytes()
        else:
            raw_bytes = bytes(image_input)
        dest_path.write_bytes(raw_bytes)
        file_size = dest_path.stat().st_size
        file_hash = hashlib.sha256(raw_bytes).hexdigest()
        return {
            "file_name": file_name,
            "file_path": str(dest_path.resolve()),
            "file_size": file_size,
            "file_hash": file_hash,
        }

    if isinstance(image_input, (str, Path)):
        p = Path(image_input)
        img = Image.open(p)
    else:
        img = Image.open(io.BytesIO(image_input))

    # Handle image mode: preserve RGBA if alpha exists, else convert to RGB
    if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
        converted_img = img.convert("RGBA")
    else:
        converted_img = img.convert("RGB")

    # Step 1: Try qualities [85, 75, 65, 50, 40]
    final_bytes: bytes | None = None
    for q in [85, 75, 65, 50, 40]:
        buf = io.BytesIO()
        converted_img.save(buf, format="WEBP", quality=q, method=4)
        if buf.tell() <= max_bytes:
            final_bytes = buf.getvalue()
            break

    # Step 2: If still > max_bytes, resize iteratively
    if not final_bytes:
        cur = converted_img.copy()
        while True:
            w, h = cur.size
            if w <= 300 or h <= 300:
                buf = io.BytesIO()
                cur.save(buf, format="WEBP", quality=40, method=4)
                final_bytes = buf.getvalue()
                break
            cur = cur.resize((int(w * 0.82), int(h * 0.82)), Image.Resampling.LANCZOS)
            buf = io.BytesIO()
            cur.save(buf, format="WEBP", quality=50, method=4)
            if buf.tell() <= max_bytes:
                final_bytes = buf.getvalue()
                break

    dest_path.write_bytes(final_bytes)
    file_size = dest_path.stat().st_size
    file_hash = hashlib.sha256(final_bytes).hexdigest()

    return {
        "file_name": file_name,
        "file_path": str(dest_path.resolve()),
        "file_size": file_size,
        "file_hash": file_hash,
    }

_DB_LOCK = threading.RLock()

DEFAULT_ANGLES = [
    {
        "slug": "syukur",
        "name": "Rasa Syukur & Hal Sederhana",
        "instruction": (
            "Soroti objek atau suasana di foto sebagai pengingat nikmat kecil dalam hidup sehari-hari. "
            "Ceritakan betapa berharganya kecukupan sederhana di rumah meski hidup sedang tidak mudah. "
            "Nada hangat, membumi, penuh syukur, sudut pandang orang pertama (aku/saya/kita)."
        ),
        "is_default": 1,
        "is_active": 1,
        "sort_order": 1,
    },
    {
        "slug": "apresiasi",
        "name": "Apresiasi Perjuangan & Nafkah",
        "instruction": (
            "Kaitkan benda di foto dengan perjuangan orang-orang di baliknya (petani, pengrajin, penjual kecil, "
            "atau kurir yang bekerja panas-hujan). Ajak pembaca saling menghargai jerih payah pencari nafkah halal "
            "dengan bahasa tulus tanpa menyebut merek atau toko."
        ),
        "is_default": 1,
        "is_active": 1,
        "sort_order": 2,
    },
    {
        "slug": "nostalgia",
        "name": "Cerita Personal & Nostalgia Keluarga",
        "instruction": (
            "Jadikan benda atau suasana tersebut sebagai pemicu kenangan hangat tentang keluarga, orang tua, "
            "kebiasaan di rumah, atau masa perantauan. Buat kalimat yang akrab sehingga pembaca merasa tersentuh "
            "dan teringat keluarga mereka sendiri."
        ),
        "is_default": 1,
        "is_active": 1,
        "sort_order": 3,
    },
    {
        "slug": "doa",
        "name": "Refleksi Singkat & Doa Bersama",
        "instruction": (
            "Tulis status pendek 2-4 kalimat yang menyapa perasaan pembaca yang mungkin sedang lelah bekerja hari ini. "
            "Beri penguatan yang tenang (tidak menggurui) dan tutup dengan doa tulus yang relevan dengan keseharian."
        ),
        "is_default": 1,
        "is_active": 1,
        "sort_order": 4,
    },
]

DEFAULT_SETTINGS = {
    "provider": "nvidia",
    "endpoint": "https://integrate.api.nvidia.com/v1/chat/completions",
    "api_key": "",
    "vision_model": "meta/llama-3.2-90b-vision-instruct",
    "text_model": "meta/llama-3.3-70b-instruct",
    "versions_per_angle": "3",
    "concurrency": "2",
    "delay_ms": "1200",
    "max_retries": "3",
    "custom_rules": "",
}


def now_iso() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def get_conn() -> sqlite3.Connection:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH), timeout=30.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    return conn


def init_db() -> None:
    with _DB_LOCK:
        conn = get_conn()
        try:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS products (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    product_key TEXT NOT NULL UNIQUE,
                    product_name TEXT NOT NULL,
                    clean_topic TEXT NOT NULL,
                    description TEXT DEFAULT '',
                    reviews_json TEXT DEFAULT '[]',
                    total_reviews INTEGER DEFAULT 0,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS images (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
                    file_hash TEXT NOT NULL UNIQUE,
                    file_path TEXT NOT NULL,
                    file_name TEXT NOT NULL,
                    file_size INTEGER DEFAULT 0,
                    review_author TEXT DEFAULT '',
                    review_text TEXT DEFAULT '',
                    visual_summary TEXT DEFAULT '',
                    visual_status TEXT DEFAULT 'pending',
                    caption_status TEXT DEFAULT 'pending',
                    last_error TEXT DEFAULT '',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS angles (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    slug TEXT NOT NULL UNIQUE,
                    name TEXT NOT NULL,
                    instruction TEXT NOT NULL,
                    is_default INTEGER DEFAULT 0,
                    is_active INTEGER DEFAULT 1,
                    sort_order INTEGER DEFAULT 100,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS captions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    image_id INTEGER REFERENCES images(id) ON DELETE SET NULL,
                    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
                    angle_slug TEXT NOT NULL,
                    angle_name TEXT NOT NULL,
                    version_no INTEGER DEFAULT 1,
                    pipeline_mode TEXT NOT NULL,
                    batch_scope TEXT DEFAULT 'per_image',
                    review_ref TEXT DEFAULT '',
                    model_used TEXT DEFAULT '',
                    caption_text TEXT NOT NULL,
                    usage_status TEXT DEFAULT 'unused',
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS accounts (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    niche TEXT DEFAULT '',
                    account_type TEXT DEFAULT 'Personal',
                    status TEXT DEFAULT 'active',
                    notes TEXT DEFAULT '',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS schedules (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    account_id INTEGER REFERENCES accounts(id) ON DELETE CASCADE,
                    schedule_date TEXT NOT NULL,
                    schedule_time TEXT DEFAULT '09:00',
                    caption_text TEXT DEFAULT '',
                    image_url TEXT DEFAULT '',
                    status TEXT DEFAULT 'draft',
                    notes TEXT DEFAULT '',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS jobs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    mode TEXT NOT NULL,
                    status TEXT NOT NULL,
                    total_items INTEGER DEFAULT 0,
                    processed_items INTEGER DEFAULT 0,
                    success_items INTEGER DEFAULT 0,
                    failed_items INTEGER DEFAULT 0,
                    config_json TEXT DEFAULT '{}',
                    last_message TEXT DEFAULT '',
                    started_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS settings (
                    key TEXT PRIMARY KEY,
                    value TEXT DEFAULT ''
                );

                CREATE INDEX IF NOT EXISTS idx_images_product_status
                    ON images(product_id, caption_status);
                CREATE INDEX IF NOT EXISTS idx_images_caption_status
                    ON images(caption_status);
                CREATE INDEX IF NOT EXISTS idx_images_visual_status
                    ON images(visual_status);
                CREATE INDEX IF NOT EXISTS idx_captions_product
                    ON captions(product_id);
                CREATE INDEX IF NOT EXISTS idx_captions_angle
                    ON captions(angle_slug);
                CREATE INDEX IF NOT EXISTS idx_captions_usage
                    ON captions(usage_status);
                CREATE INDEX IF NOT EXISTS idx_captions_created
                    ON captions(created_at DESC);
                CREATE INDEX IF NOT EXISTS idx_schedules_date
                    ON schedules(schedule_date);
                CREATE INDEX IF NOT EXISTS idx_schedules_account
                    ON schedules(account_id);
                CREATE INDEX IF NOT EXISTS idx_schedules_status
                    ON schedules(status);
                CREATE INDEX IF NOT EXISTS idx_accounts_status
                    ON accounts(status);
                """
            )

            # Safe schema migration for existing captions.db files
            cap_cols = {r["name"] for r in conn.execute("PRAGMA table_info(captions)").fetchall()}
            if "batch_scope" not in cap_cols:
                conn.execute("ALTER TABLE captions ADD COLUMN batch_scope TEXT DEFAULT 'per_image'")
            if "review_ref" not in cap_cols:
                conn.execute("ALTER TABLE captions ADD COLUMN review_ref TEXT DEFAULT ''")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_captions_scope ON captions(batch_scope)")

            img_cols = {r["name"] for r in conn.execute("PRAGMA table_info(images)").fetchall()}
            if "hide_review" not in img_cols:
                conn.execute("ALTER TABLE images ADD COLUMN hide_review INTEGER DEFAULT 0")

            # FTS5 virtual table + triggers for fast text search across 50k+ captions
            conn.executescript(
                """
                CREATE VIRTUAL TABLE IF NOT EXISTS captions_fts
                USING fts5(caption_text, angle_name, content='captions', content_rowid='id');

                CREATE TRIGGER IF NOT EXISTS captions_ai AFTER INSERT ON captions BEGIN
                    INSERT INTO captions_fts(rowid, caption_text, angle_name)
                    VALUES (new.id, new.caption_text, new.angle_name);
                END;

                CREATE TRIGGER IF NOT EXISTS captions_ad AFTER DELETE ON captions BEGIN
                    INSERT INTO captions_fts(captions_fts, rowid, caption_text, angle_name)
                    VALUES ('delete', old.id, old.caption_text, old.angle_name);
                END;

                CREATE TRIGGER IF NOT EXISTS captions_au AFTER UPDATE ON captions BEGIN
                    INSERT INTO captions_fts(captions_fts, rowid, caption_text, angle_name)
                    VALUES ('delete', old.id, old.caption_text, old.angle_name);
                    INSERT INTO captions_fts(rowid, caption_text, angle_name)
                    VALUES (new.id, new.caption_text, new.angle_name);
                END;
                """
            )

            ts = now_iso()
            for ang in DEFAULT_ANGLES:
                conn.execute(
                    """
                    INSERT OR IGNORE INTO angles (slug, name, instruction, is_default, is_active, sort_order, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        ang["slug"],
                        ang["name"],
                        ang["instruction"],
                        ang["is_default"],
                        ang["is_active"],
                        ang["sort_order"],
                        ts,
                    ),
                )

            for k, v in DEFAULT_SETTINGS.items():
                conn.execute("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)", (k, v))

            # Any leftover 'processing' items from an abrupt crash revert to 'pending'
            conn.execute("UPDATE images SET caption_status='pending' WHERE caption_status='processing'")
            conn.execute("UPDATE jobs SET status='paused', last_message='Server restart - siap dilanjutkan' WHERE status='running'")

            conn.commit()
        finally:
            conn.close()


def normalize_product_key(name: str) -> str:
    cleaned = re.sub(r"[^a-z0-9]+", "-", (name or "produk").lower()).strip("-")
    return cleaned or "produk-shopee"


def clean_product_topic(name: str) -> str:
    """De-commercialize a Shopee SKU title into a natural everyday object phrase."""
    if not name:
        return "kebutuhan sehari-hari di rumah"
    text = name
    # Remove bracketed promo tags like [COD], (Murah), 【Termurah】
    text = re.sub(r"[\[\(【][^\]\)】]{1,40}[\]\)】]", " ", text)
    # Strip promo buzzwords
    buzzwords = (
        r"\b(cod|promo|murah|termurah|terlaris|diskon|flash\s*sale|gratis\s*ongkir|"
        r"original|ori|ready\s*stock|best\s*seller|super\s*fresh|grosir|eceran|bisa\s*cod)\b"
    )
    text = re.sub(buzzwords, " ", text, flags=re.IGNORECASE)
    # Strip weights/units/counts (500 gr, 1kg, 250 ml, isi 10 pcs)
    text = re.sub(r"\b\d+(?:[.,]\d+)?\s*(?:gr|gram|kg|ons|ml|l|liter|pcs|buah|pack|bks|sachet|cm|mm)\b", " ", text, flags=re.IGNORECASE)
    # If slash separates synonyms like "Cabe / Cabai Rawit Merah", pick the cleaner part
    if "/" in text:
        parts = [p.strip() for p in text.split("/") if p.strip()]
        if parts:
            text = max(parts, key=len) if len(parts[-1]) < 4 else parts[-1]
    text = re.sub(r"\s+", " ", text).strip(" -|/,.")
    return text.lower() if text else "kebutuhan sehari-hari di rumah"


def compute_sha256(file_path: Path) -> str:
    h = hashlib.sha256()
    with file_path.open("rb") as f:
        while True:
            chunk = f.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def compute_review_fingerprint(review: dict[str, Any] | str) -> str:
    """Compute a stable content-based fingerprint for a review, independent of array index."""
    if isinstance(review, str):
        clean_s = review.strip()
        if clean_s.startswith("{") and clean_s.endswith("}"):
            try:
                obj = json.loads(clean_s)
                return compute_review_fingerprint(obj)
            except Exception:
                pass
        if len(clean_s) <= 32 and re.match(r"^(id:[^|]+|[a-f0-9]{16,32})$", clean_s):
            return clean_s
        return hashlib.sha1(clean_s.lower().encode("utf-8")).hexdigest()[:24]

    if not isinstance(review, dict):
        return ""

    rid = str(review.get("id") or "").strip()
    if rid:
        return f"id:{rid}"

    author = str(review.get("author") or "").strip().lower()
    comment = str(review.get("comment") or "").strip().lower()
    comment = re.sub(r"\s+", " ", comment)[:100]
    raw = f"{author}|{comment}"
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:24]


def upsert_product_and_merge_reviews(
    product_name: str,
    description: str,
    reviews: list[dict[str, Any]],
) -> tuple[int, int]:
    """Insert or merge reviews for identical Shopee products. Returns (product_id, new_reviews_added)."""
    key = normalize_product_key(product_name)
    topic = clean_product_topic(product_name)
    ts = now_iso()

    with _DB_LOCK:
        conn = get_conn()
        try:
            row = conn.execute("SELECT * FROM products WHERE product_key = ?", (key,)).fetchone()
            if row:
                existing_reviews = json.loads(row["reviews_json"] or "[]")
                seen = {compute_review_fingerprint(r) for r in existing_reviews}
                seen.discard("")
                added = 0
                for r in reviews:
                    sig = compute_review_fingerprint(r)
                    if sig and sig not in seen:
                        seen.add(sig)
                        existing_reviews.append(r)
                        added += 1

                merged_desc = row["description"] or ""
                if description and len(description) > len(merged_desc):
                    merged_desc = description

                conn.execute(
                    """
                    UPDATE products
                    SET description = ?, reviews_json = ?, total_reviews = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (merged_desc, json.dumps(existing_reviews, ensure_ascii=False), len(existing_reviews), ts, row["id"]),
                )
                conn.commit()
                return int(row["id"]), added

            # Deduplicate incoming reviews before first insert
            deduped = []
            seen = set()
            for r in reviews:
                sig = compute_review_fingerprint(r)
                if sig and sig not in seen:
                    seen.add(sig)
                    deduped.append(r)

            cur = conn.execute(
                """
                INSERT INTO products (product_key, product_name, clean_topic, description, reviews_json, total_reviews, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (key, product_name, topic, description or "", json.dumps(deduped, ensure_ascii=False), len(deduped), ts, ts),
            )
            conn.commit()
            return int(cur.lastrowid), len(deduped)
        finally:
            conn.close()


def insert_image_if_new(
    product_id: int,
    file_path: Path,
    review_author: str = "",
    review_text: str = "",
) -> tuple[bool, int]:
    """Hash image file and insert if SHA-256 doesn't exist yet. Returns (inserted_new, image_id)."""
    file_hash = compute_sha256(file_path)
    file_size = file_path.stat().st_size
    abs_path = str(file_path.resolve())
    ts = now_iso()

    with _DB_LOCK:
        conn = get_conn()
        try:
            existing = conn.execute("SELECT id, file_path FROM images WHERE file_hash = ?", (file_hash,)).fetchone()
            if existing:
                # Update path if moved on disk, keep cached visual_summary/captions untouched
                if existing["file_path"] != abs_path:
                    conn.execute(
                        "UPDATE images SET file_path = ?, file_name = ?, updated_at = ? WHERE id = ?",
                        (abs_path, file_path.name, ts, existing["id"]),
                    )
                    conn.commit()
                return False, int(existing["id"])

            cur = conn.execute(
                """
                INSERT INTO images (
                    product_id, file_hash, file_path, file_name, file_size,
                    review_author, review_text, visual_status, caption_status, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 'pending', ?, ?)
                """,
                (product_id, file_hash, abs_path, file_path.name, file_size, review_author, review_text, ts, ts),
            )
            conn.commit()
            return True, int(cur.lastrowid)
        finally:
            conn.close()


def insert_processed_image_if_new(
    product_id: int,
    file_hash: str,
    file_path: str,
    file_name: str,
    file_size: int,
    review_author: str = "",
    review_text: str = "",
) -> tuple[bool, int]:
    """Insert already-converted .webp image if hash doesn't exist yet."""
    ts = now_iso()
    with _DB_LOCK:
        conn = get_conn()
        try:
            existing = conn.execute("SELECT id FROM images WHERE file_hash = ?", (file_hash,)).fetchone()
            if existing:
                return False, int(existing["id"])

            cur = conn.execute(
                """
                INSERT INTO images (
                    product_id, file_hash, file_path, file_name, file_size,
                    review_author, review_text, visual_status, caption_status, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 'pending', ?, ?)
                """,
                (product_id, file_hash, file_path, file_name, file_size, review_author, review_text, ts, ts),
            )
            conn.commit()
            return True, int(cur.lastrowid)
        finally:
            conn.close()


def save_non_extract_image(image_bytes: bytes, original_name: str = "") -> dict[str, Any]:
    """Process single upload image: convert to .webp, compress < 200KB, rename with 8-char nanoid, save to images table."""
    with _DB_LOCK:
        conn = get_conn()
        try:
            # 1. Get or create general non-extract product
            gen_prod = conn.execute(
                "SELECT id FROM products WHERE product_key = 'galeri_umum_non_extract'"
            ).fetchone()
            if gen_prod:
                product_id = int(gen_prod["id"])
            else:
                ts = now_iso()
                cur = conn.execute(
                    """
                    INSERT INTO products (product_key, product_name, clean_topic, description, reviews_json, total_reviews, created_at, updated_at)
                    VALUES ('galeri_umum_non_extract', 'Galeri Umum (Non-Extract)', 'Galeri Umum', 'Koleksi foto upload manual tanpa ekstraksi Shopee', '[]', 0, ?, ?)
                    """,
                    (ts, ts),
                )
                conn.commit()
                product_id = int(cur.lastrowid)

            # 2. Process image to webp < 200KB with 8-char nanoid
            res = process_and_save_webp(image_bytes, prefix="")
            file_hash = res["file_hash"]
            file_path = res["file_path"]
            file_name = res["file_name"]
            file_size = res["file_size"]
            ts = now_iso()

            # 3. Check duplicate in database
            existing = conn.execute("SELECT * FROM images WHERE file_hash = ?", (file_hash,)).fetchone()
            if existing:
                return dict(existing)

            cur = conn.execute(
                """
                INSERT INTO images (
                    product_id, file_hash, file_path, file_name, file_size,
                    review_author, review_text, visual_status, caption_status, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, '', '', 'pending', 'pending', ?, ?)
                """,
                (product_id, file_hash, file_path, file_name, file_size, ts, ts),
            )
            conn.commit()
            row = conn.execute("SELECT * FROM images WHERE id = ?", (cur.lastrowid,)).fetchone()
            return dict(row)
        finally:
            conn.close()


def save_non_extract_captions(
    topic: str,
    angles_map: dict[str, list[str]],
    instructions: str = "",
) -> dict[str, Any]:
    """Save user-generated captions grouped by angle into captions table."""
    with _DB_LOCK:
        conn = get_conn()
        try:
            ts = now_iso()
            clean_topic = topic.strip() or "Konten Non-Extract"
            safe_slug = re.sub(r"[^a-zA-Z0-9]+", "_", clean_topic.lower()).strip("_") or "general"
            product_key = f"non_extract_{safe_slug}"

            existing_prod = conn.execute("SELECT id FROM products WHERE product_key = ?", (product_key,)).fetchone()
            if existing_prod:
                product_id = int(existing_prod["id"])
            else:
                cur = conn.execute(
                    """
                    INSERT INTO products (product_key, product_name, clean_topic, description, reviews_json, total_reviews, created_at, updated_at)
                    VALUES (?, ?, ?, ?, '[]', 0, ?, ?)
                    """,
                    (product_key, f"Non-Extract: {clean_topic}", clean_topic, instructions, ts, ts),
                )
                conn.commit()
                product_id = int(cur.lastrowid)

            angle_rows = conn.execute("SELECT slug, name FROM angles").fetchall()
            known_angles = {r["slug"]: r["name"] for r in angle_rows}

            saved_items = []
            for angle_key, cap_list in angles_map.items():
                if not isinstance(cap_list, list):
                    continue
                angle_slug = str(angle_key).strip().lower()
                angle_name = known_angles.get(angle_slug, angle_key.replace("_", " ").title())

                for idx, text in enumerate(cap_list, start=1):
                    caption_str = str(text).strip()
                    if not caption_str:
                        continue
                    cur_cap = conn.execute(
                        """
                        INSERT INTO captions (
                            image_id, product_id, angle_slug, angle_name, version_no,
                            pipeline_mode, batch_scope, review_ref, model_used,
                            caption_text, usage_status, created_at
                        ) VALUES (NULL, ?, ?, ?, ?, 'non_extract', 'manual', '', 'user_json', ?, 'unused', ?)
                        """,
                        (product_id, angle_slug, angle_name, idx, caption_str, ts),
                    )
                    saved_items.append({
                        "id": cur_cap.lastrowid,
                        "caption_text": caption_str,
                        "angle_slug": angle_slug,
                        "angle_name": angle_name,
                    })

            conn.commit()
            return {
                "success": True,
                "product_id": product_id,
                "clean_topic": clean_topic,
                "saved_count": len(saved_items),
                "items": saved_items,
            }
        finally:
            conn.close()


def get_settings() -> dict[str, str]:
    conn = get_conn()
    try:
        rows = conn.execute("SELECT key, value FROM settings").fetchall()
        data = dict(DEFAULT_SETTINGS)
        for r in rows:
            data[r["key"]] = r["value"]
        return data
    finally:
        conn.close()


def update_settings(payload: dict[str, Any]) -> dict[str, str]:
    with _DB_LOCK:
        conn = get_conn()
        try:
            for k, v in payload.items():
                if k in DEFAULT_SETTINGS or k.startswith("custom_"):
                    conn.execute(
                        "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                        (k, str(v if v is not None else "")),
                    )
            conn.commit()
        finally:
            conn.close()
    return get_settings()


def get_angles(active_only: bool = False) -> list[dict[str, Any]]:
    conn = get_conn()
    try:
        q = "SELECT * FROM angles"
        if active_only:
            q += " WHERE is_active = 1"
        q += " ORDER BY sort_order ASC, id ASC"
        return [dict(r) for r in conn.execute(q).fetchall()]
    finally:
        conn.close()


def create_angle(name: str, instruction: str) -> dict[str, Any]:
    slug_base = re.sub(r"[^a-z0-9]+", "_", name.lower()).strip("_") or "custom"
    ts = now_iso()
    with _DB_LOCK:
        conn = get_conn()
        try:
            slug = slug_base
            counter = 1
            while conn.execute("SELECT 1 FROM angles WHERE slug = ?", (slug,)).fetchone():
                counter += 1
                slug = f"{slug_base}_{counter}"
            max_order = conn.execute("SELECT COALESCE(MAX(sort_order), 0) FROM angles").fetchone()[0]
            cur = conn.execute(
                """
                INSERT INTO angles (slug, name, instruction, is_default, is_active, sort_order, created_at)
                VALUES (?, ?, ?, 0, 1, ?, ?)
                """,
                (slug, name.strip(), instruction.strip(), max_order + 1, ts),
            )
            conn.commit()
            row = conn.execute("SELECT * FROM angles WHERE id = ?", (cur.lastrowid,)).fetchone()
            return dict(row)
        finally:
            conn.close()


def update_angle(angle_id: int, fields: dict[str, Any]) -> dict[str, Any] | None:
    allowed = {"name", "instruction", "is_active", "sort_order"}
    updates = {k: v for k, v in fields.items() if k in allowed}
    if not updates:
        return None
    with _DB_LOCK:
        conn = get_conn()
        try:
            cols = ", ".join(f"{k} = ?" for k in updates)
            vals = list(updates.values()) + [angle_id]
            conn.execute(f"UPDATE angles SET {cols} WHERE id = ?", vals)
            conn.commit()
            row = conn.execute("SELECT * FROM angles WHERE id = ?", (angle_id,)).fetchone()
            return dict(row) if row else None
        finally:
            conn.close()


def delete_angle(angle_id: int) -> bool:
    with _DB_LOCK:
        conn = get_conn()
        try:
            cur = conn.execute("DELETE FROM angles WHERE id = ?", (angle_id,))
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()


def reset_default_angles() -> list[dict[str, Any]]:
    ts = now_iso()
    with _DB_LOCK:
        conn = get_conn()
        try:
            for ang in DEFAULT_ANGLES:
                conn.execute(
                    """
                    INSERT INTO angles (slug, name, instruction, is_default, is_active, sort_order, created_at)
                    VALUES (?, ?, ?, 1, 1, ?, ?)
                    ON CONFLICT(slug) DO UPDATE SET
                        name = excluded.name,
                        instruction = excluded.instruction,
                        is_default = 1,
                        is_active = 1,
                        sort_order = excluded.sort_order
                    """,
                    (ang["slug"], ang["name"], ang["instruction"], ang["sort_order"], ts),
                )
            conn.commit()
        finally:
            conn.close()
    return get_angles()


def get_db_stats() -> dict[str, Any]:
    conn = get_conn()
    try:
        products_count = conn.execute("SELECT COUNT(*) FROM products").fetchone()[0]
        img_stats = conn.execute(
            """
            SELECT
                COUNT(*) AS total,
                SUM(CASE WHEN caption_status = 'pending' THEN 1 ELSE 0 END) AS pending,
                SUM(CASE WHEN caption_status = 'processing' THEN 1 ELSE 0 END) AS processing,
                SUM(CASE WHEN caption_status = 'done' THEN 1 ELSE 0 END) AS done,
                SUM(CASE WHEN caption_status = 'failed' THEN 1 ELSE 0 END) AS failed,
                SUM(CASE WHEN visual_status = 'done' THEN 1 ELSE 0 END) AS visual_cached
            FROM images
            """
        ).fetchone()
        cap_stats = conn.execute(
            """
            SELECT
                COUNT(*) AS total,
                SUM(CASE WHEN usage_status = 'unused' THEN 1 ELSE 0 END) AS unused,
                SUM(CASE WHEN usage_status = 'posted' THEN 1 ELSE 0 END) AS posted,
                SUM(CASE WHEN usage_status = 'archived' THEN 1 ELSE 0 END) AS archived
            FROM captions
            """
        ).fetchone()
        accounts_count = conn.execute("SELECT COUNT(*) FROM accounts").fetchone()[0]
        schedules_count = conn.execute("SELECT COUNT(*) FROM schedules").fetchone()[0]
        db_bytes = DB_PATH.stat().st_size if DB_PATH.exists() else 0
        return {
            "products": products_count,
            "images": {
                "total": img_stats["total"] or 0,
                "pending": img_stats["pending"] or 0,
                "processing": img_stats["processing"] or 0,
                "done": img_stats["done"] or 0,
                "failed": img_stats["failed"] or 0,
                "visual_cached": img_stats["visual_cached"] or 0,
            },
            "captions": {
                "total": cap_stats["total"] or 0,
                "unused": cap_stats["unused"] or 0,
                "posted": cap_stats["posted"] or 0,
                "archived": cap_stats["archived"] or 0,
            },
            "accounts": accounts_count,
            "schedules": schedules_count,
            "db_size_mb": round(db_bytes / (1024 * 1024), 2),
            "db_path": str(DB_PATH),
        }
    finally:
        conn.close()


def get_products_with_stats() -> list[dict[str, Any]]:
    conn = get_conn()
    try:
        rows = conn.execute(
            """
            SELECT
                p.id, p.product_key, p.product_name, p.clean_topic, p.description, p.total_reviews, p.updated_at,
                COUNT(DISTINCT i.id) AS total_images,
                SUM(CASE WHEN i.caption_status = 'done' THEN 1 ELSE 0 END) AS done_images,
                (SELECT COUNT(*) FROM captions c WHERE c.product_id = p.id) AS total_captions
            FROM products p
            LEFT JOIN images i ON i.product_id = p.id
            GROUP BY p.id
            ORDER BY p.updated_at DESC
            """
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def update_product_topic(product_id: int, clean_topic: str) -> dict[str, Any] | None:
    with _DB_LOCK:
        conn = get_conn()
        try:
            conn.execute(
                "UPDATE products SET clean_topic = ?, updated_at = ? WHERE id = ?",
                (clean_topic.strip(), now_iso(), product_id),
            )
            conn.commit()
            row = conn.execute("SELECT * FROM products WHERE id = ?", (product_id,)).fetchone()
            return dict(row) if row else None
        finally:
            conn.close()


def get_images_paginated(
    page: int = 1,
    limit: int = 24,
    product_id: int | None = None,
    status: str = "",
    search: str = "",
    review_ref: str = "",
) -> dict[str, Any]:
    page = max(1, page)
    limit = max(1, min(100, limit))
    offset = (page - 1) * limit

    def _run_query(use_review_filter: bool) -> tuple[int, list[dict[str, Any]]]:
        where = []
        params: list[Any] = []
        if product_id:
            where.append("i.product_id = ?")
            params.append(product_id)
        if status:
            where.append("i.caption_status = ?")
            params.append(status)
        if search and search.strip():
            like_q = f"%{search.strip()}%"
            where.append("(i.file_name LIKE ? OR i.review_author LIKE ? OR i.review_text LIKE ? OR p.clean_topic LIKE ?)")
            params.extend([like_q, like_q, like_q, like_q])
        if use_review_filter and review_ref.strip():
            # review_ref format stored as JSON {"author": ..., "comment": ...} or plain author string
            ref_author = ""
            ref_comment = ""
            try:
                parsed = json.loads(review_ref)
                if isinstance(parsed, dict):
                    ref_author = str(parsed.get("author") or "").strip()
                    ref_comment = str(parsed.get("comment") or "").strip()
            except Exception:
                ref_author = review_ref.strip()

            sub_parts = []
            if ref_author:
                sub_parts.append("LOWER(i.review_author) = LOWER(?)")
                params.append(ref_author)
            if ref_comment and len(ref_comment) >= 8:
                sub_parts.append("i.review_text LIKE ?")
                params.append(f"%{ref_comment[:60]}%")
            if sub_parts:
                where.append("(" + " OR ".join(sub_parts) + ")")

        where_sql = ("WHERE " + " AND ".join(where)) if where else ""
        conn = get_conn()
        try:
            total = conn.execute(
                f"SELECT COUNT(*) FROM images i JOIN products p ON p.id = i.product_id {where_sql}",
                params,
            ).fetchone()[0]
            rows = conn.execute(
                f"""
                SELECT
                    i.*, p.product_name, p.clean_topic,
                    (SELECT COUNT(*) FROM captions c WHERE c.image_id = i.id) AS caption_count
                FROM images i
                JOIN products p ON p.id = i.product_id
                {where_sql}
                ORDER BY p.id ASC, i.id DESC
                LIMIT ? OFFSET ?
                """,
                params + [limit, offset],
            ).fetchall()
            return total, [dict(r) for r in rows]
        finally:
            conn.close()

    fallback_to_product = False
    if review_ref and review_ref.strip():
        total, items = _run_query(use_review_filter=True)
        if total == 0 and product_id:
            fallback_to_product = True
            total, items = _run_query(use_review_filter=False)
    else:
        total, items = _run_query(use_review_filter=False)

    return {
        "items": items,
        "total": total,
        "page": page,
        "limit": limit,
        "total_pages": max(1, (total + limit - 1) // limit),
        "fallback_to_product": fallback_to_product,
    }


def save_generated_captions(
    product_id: int,
    image_id: int | None,
    mode: str,
    model_used: str,
    entries: list[dict[str, Any]],
    batch_scope: str = "per_image",
    review_ref: str = "",
    review_obj: dict[str, Any] | None = None,
) -> int:
    """Save generated captions into SQLite, mark image done, and sync associated review images if any."""
    ts = now_iso()
    with _DB_LOCK:
        conn = get_conn()
        try:
            # If image_id is not specified but review_obj is provided, find matching images in database
            matched_image_ids: list[int] = []
            if review_obj and product_id:
                saved_files = [Path(fn).name.lower() for fn in (review_obj.get("savedImageFiles") or [])]
                if saved_files:
                    placeholders = ",".join("?" for _ in saved_files)
                    rows = conn.execute(
                        f"SELECT id FROM images WHERE product_id = ? AND LOWER(file_name) IN ({placeholders})",
                        [product_id, *saved_files],
                    ).fetchall()
                    matched_image_ids.extend(r["id"] for r in rows)

                if not matched_image_ids:
                    r_author = str(review_obj.get("author") or "").strip()
                    r_cmt = str(review_obj.get("comment") or "").strip()[:80]
                    if r_author or len(r_cmt) >= 5:
                        conds = ["product_id = ?"]
                        params = [product_id]
                        if r_author:
                            conds.append("LOWER(review_author) = LOWER(?)")
                            params.append(r_author)
                        if len(r_cmt) >= 5:
                            conds.append("SUBSTR(review_text, 1, 50) = ?")
                            params.append(r_cmt[:50])
                        rows = conn.execute(f"SELECT id FROM images WHERE {' AND '.join(conds)}", params).fetchall()
                        matched_image_ids.extend(r["id"] for r in rows)

            effective_image_id = image_id or (matched_image_ids[0] if matched_image_ids else None)

            inserted = 0
            for item in entries:
                text = (item.get("caption_text") or "").strip()
                if not text:
                    continue
                conn.execute(
                    """
                    INSERT INTO captions (
                        image_id, product_id, angle_slug, angle_name, version_no,
                        pipeline_mode, batch_scope, review_ref, model_used, caption_text, usage_status, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unused', ?)
                    """,
                    (
                        effective_image_id,
                        product_id,
                        item.get("angle_slug", "custom"),
                        item.get("angle_name", "Custom"),
                        int(item.get("version_no", 1)),
                        mode,
                        batch_scope,
                        review_ref,
                        model_used,
                        text,
                        ts,
                    ),
                )
                inserted += 1

            if inserted > 0:
                target_img_ids = set()
                if image_id is not None:
                    target_img_ids.add(image_id)
                if matched_image_ids:
                    target_img_ids.update(matched_image_ids)

                if target_img_ids:
                    placeholders = ",".join("?" for _ in target_img_ids)
                    conn.execute(
                        f"UPDATE images SET caption_status = 'done', last_error = '', updated_at = ? WHERE id IN ({placeholders})",
                        [ts, *target_img_ids],
                    )

            conn.commit()
            return inserted
        finally:
            conn.close()


def get_captions_paginated(
    page: int = 1,
    limit: int = 24,
    product_id: int | None = None,
    angle_slug: str = "",
    mode: str = "",
    batch_scope: str = "",
    usage_status: str = "",
    search: str = "",
) -> dict[str, Any]:
    page = max(1, page)
    limit = max(1, min(200, limit))
    offset = (page - 1) * limit

    where = []
    params: list[Any] = []
    joins = """
        JOIN products p ON p.id = c.product_id
        LEFT JOIN images i ON i.id = c.image_id
    """

    if search and search.strip():
        # Clean FTS5 query safely
        terms = [re.sub(r'["\'*]', "", t) for t in search.strip().split() if t.strip()]
        if terms:
            fts_query = " ".join(f'"{t}"*' for t in terms)
            joins += " JOIN captions_fts fts ON fts.rowid = c.id"
            where.append("captions_fts MATCH ?")
            params.append(fts_query)

    if product_id:
        where.append("c.product_id = ?")
        params.append(product_id)
    if angle_slug:
        where.append("c.angle_slug = ?")
        params.append(angle_slug)
    if mode:
        where.append("c.pipeline_mode = ?")
        params.append(mode)
    if batch_scope:
        where.append("c.batch_scope = ?")
        params.append(batch_scope)
    if usage_status:
        where.append("c.usage_status = ?")
        params.append(usage_status)

    where_sql = ("WHERE " + " AND ".join(where)) if where else ""
    conn = get_conn()
    try:
        total = conn.execute(f"SELECT COUNT(*) FROM captions c {joins} {where_sql}", params).fetchone()[0]
        rows = conn.execute(
            f"""
            SELECT
                c.*, p.product_name, p.clean_topic,
                i.file_name, i.visual_summary
            FROM captions c
            {joins}
            {where_sql}
            ORDER BY c.id DESC
            LIMIT ? OFFSET ?
            """,
            params + [limit, offset],
        ).fetchall()
        return {
            "items": [dict(r) for r in rows],
            "total": total,
            "page": page,
            "limit": limit,
            "total_pages": max(1, (total + limit - 1) // limit),
        }
    finally:
        conn.close()


def update_caption(caption_id: int, fields: dict[str, Any]) -> dict[str, Any] | None:
    allowed = {"caption_text", "usage_status"}
    updates = {k: v for k, v in fields.items() if k in allowed}
    if not updates:
        return None
    with _DB_LOCK:
        conn = get_conn()
        try:
            cols = ", ".join(f"{k} = ?" for k in updates)
            conn.execute(f"UPDATE captions SET {cols} WHERE id = ?", list(updates.values()) + [caption_id])
            conn.commit()
            row = conn.execute("SELECT * FROM captions WHERE id = ?", (caption_id,)).fetchone()
            return dict(row) if row else None
        finally:
            conn.close()


def delete_caption(caption_id: int) -> bool:
    with _DB_LOCK:
        conn = get_conn()
        try:
            cur = conn.execute("DELETE FROM captions WHERE id = ?", (caption_id,))
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()


def clear_database(scope: str = "captions_only") -> dict[str, Any]:
    """Clear captions or all content tables safely while preserving settings & angles."""
    with _DB_LOCK:
        conn = get_conn()
        try:
            if scope == "all_content":
                conn.execute("DELETE FROM captions;")
                conn.execute("DELETE FROM images;")
                conn.execute("DELETE FROM products;")
                conn.execute("DELETE FROM jobs;")
                conn.execute("INSERT INTO captions_fts(captions_fts) VALUES ('rebuild');")
            elif scope == "captions_only":
                conn.execute("DELETE FROM captions;")
                conn.execute("INSERT INTO captions_fts(captions_fts) VALUES ('rebuild');")
                conn.execute("UPDATE images SET caption_status = 'pending', last_error = '', updated_at = ?;", (now_iso(),))
            else:
                raise ValueError(f"Scope clear tidak dikenal: {scope}")
            conn.commit()

            # Compact DB file & truncate WAL log
            conn.isolation_level = None
            conn.execute("PRAGMA wal_checkpoint(TRUNCATE);")
            conn.execute("VACUUM;")
        finally:
            conn.close()

    return get_db_stats()


# ---------------------------------------------------------------------------
# Accounts & Scheduling (Task 9)
# ---------------------------------------------------------------------------

def get_accounts(status: str = "") -> list[dict[str, Any]]:
    conn = get_conn()
    try:
        where = "WHERE a.status = ?" if status else ""
        params = [status] if status else []
        rows = conn.execute(
            f"""
            SELECT
                a.*,
                (SELECT COUNT(*) FROM schedules s WHERE s.account_id = a.id) AS schedule_count
            FROM accounts a
            {where}
            ORDER BY a.name COLLATE NOCASE ASC
            """,
            params,
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def create_account(payload: dict[str, Any]) -> dict[str, Any]:
    with _DB_LOCK:
        conn = get_conn()
        try:
            ts = now_iso()
            name = str(payload.get("name") or "").strip()
            if not name:
                raise ValueError("Nama akun tidak boleh kosong")
            niche = str(payload.get("niche") or "").strip()
            account_type = str(payload.get("account_type") or "Personal").strip()
            if account_type not in ("Personal", "Fanspage", "Grup"):
                account_type = "Personal"
            status = str(payload.get("status") or "active").strip()
            if status not in ("active", "inactive"):
                status = "active"
            notes = str(payload.get("notes") or "").strip()

            cur = conn.execute(
                """
                INSERT INTO accounts (name, niche, account_type, status, notes, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (name, niche, account_type, status, notes, ts, ts),
            )
            conn.commit()
            acc_id = cur.lastrowid
            row = conn.execute(
                "SELECT a.*, 0 AS schedule_count FROM accounts a WHERE a.id = ?", (acc_id,)
            ).fetchone()
            return dict(row)
        finally:
            conn.close()


def update_account(account_id: int, payload: dict[str, Any]) -> dict[str, Any] | None:
    with _DB_LOCK:
        conn = get_conn()
        try:
            allowed = {"name", "niche", "account_type", "status", "notes"}
            updates: dict[str, Any] = {}
            for k in allowed:
                if k in payload:
                    val = payload[k]
                    if k == "account_type" and val not in ("Personal", "Fanspage", "Grup"):
                        val = "Personal"
                    elif k == "status" and val not in ("active", "inactive"):
                        val = "active"
                    updates[k] = val
            if not updates:
                row = conn.execute("SELECT * FROM accounts WHERE id = ?", (account_id,)).fetchone()
                return dict(row) if row else None

            updates["updated_at"] = now_iso()
            cols = ", ".join(f"{k} = ?" for k in updates)
            conn.execute(f"UPDATE accounts SET {cols} WHERE id = ?", list(updates.values()) + [account_id])
            conn.commit()
            row = conn.execute(
                """
                SELECT a.*, (SELECT COUNT(*) FROM schedules s WHERE s.account_id = a.id) AS schedule_count
                FROM accounts a WHERE a.id = ?
                """,
                (account_id,),
            ).fetchone()
            return dict(row) if row else None
        finally:
            conn.close()


def delete_account(account_id: int) -> bool:
    with _DB_LOCK:
        conn = get_conn()
        try:
            cur = conn.execute("DELETE FROM accounts WHERE id = ?", (account_id,))
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()


def get_schedules(
    account_id: int | None = None,
    date: str = "",
    status: str = "",
) -> list[dict[str, Any]]:
    conn = get_conn()
    try:
        where = []
        params: list[Any] = []
        if account_id:
            where.append("s.account_id = ?")
            params.append(account_id)
        if date:
            where.append("s.schedule_date = ?")
            params.append(date)
        if status:
            where.append("s.status = ?")
            params.append(status)

        where_sql = ("WHERE " + " AND ".join(where)) if where else ""
        rows = conn.execute(
            f"""
            SELECT
                s.*,
                a.name AS account_name,
                a.niche AS account_niche,
                a.account_type AS account_type,
                a.status AS account_status
            FROM schedules s
            LEFT JOIN accounts a ON a.id = s.account_id
            {where_sql}
            ORDER BY s.schedule_date ASC, s.schedule_time ASC, s.id ASC
            """,
            params,
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def create_schedule(payload: dict[str, Any]) -> dict[str, Any]:
    with _DB_LOCK:
        conn = get_conn()
        try:
            ts = now_iso()
            account_id = payload.get("account_id")
            if account_id is not None:
                try:
                    account_id = int(account_id)
                except (ValueError, TypeError):
                    account_id = None

            schedule_date = str(payload.get("schedule_date") or "").strip()
            if not schedule_date:
                raise ValueError("Tanggal jadwal wajib diisi (YYYY-MM-DD)")
            schedule_time = str(payload.get("schedule_time") or "09:00").strip()
            caption_text = str(payload.get("caption_text") or "").strip()
            image_url = str(payload.get("image_url") or "").strip()
            status = str(payload.get("status") or "draft").strip()
            if status not in ("draft", "ready", "posted"):
                status = "draft"
            notes = str(payload.get("notes") or "").strip()

            cur = conn.execute(
                """
                INSERT INTO schedules (account_id, schedule_date, schedule_time, caption_text, image_url, status, notes, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (account_id, schedule_date, schedule_time, caption_text, image_url, status, notes, ts, ts),
            )
            conn.commit()
            sch_id = cur.lastrowid
            row = conn.execute(
                """
                SELECT
                    s.*,
                    a.name AS account_name,
                    a.niche AS account_niche,
                    a.account_type AS account_type,
                    a.status AS account_status
                FROM schedules s
                LEFT JOIN accounts a ON a.id = s.account_id
                WHERE s.id = ?
                """,
                (sch_id,),
            ).fetchone()
            return dict(row)
        finally:
            conn.close()


def update_schedule(schedule_id: int, payload: dict[str, Any]) -> dict[str, Any] | None:
    with _DB_LOCK:
        conn = get_conn()
        try:
            allowed = {"account_id", "schedule_date", "schedule_time", "caption_text", "image_url", "status", "notes"}
            updates: dict[str, Any] = {}
            for k in allowed:
                if k in payload:
                    val = payload[k]
                    if k == "account_id" and val is not None:
                        try:
                            val = int(val)
                        except (ValueError, TypeError):
                            val = None
                    elif k == "status" and val not in ("draft", "ready", "posted"):
                        val = "draft"
                    updates[k] = val
            if not updates:
                row = conn.execute("SELECT * FROM schedules WHERE id = ?", (schedule_id,)).fetchone()
                return dict(row) if row else None

            updates["updated_at"] = now_iso()
            cols = ", ".join(f"{k} = ?" for k in updates)
            conn.execute(f"UPDATE schedules SET {cols} WHERE id = ?", list(updates.values()) + [schedule_id])
            conn.commit()
            row = conn.execute(
                """
                SELECT
                    s.*,
                    a.name AS account_name,
                    a.niche AS account_niche,
                    a.account_type AS account_type,
                    a.status AS account_status
                FROM schedules s
                LEFT JOIN accounts a ON a.id = s.account_id
                WHERE s.id = ?
                """,
                (schedule_id,),
            ).fetchone()
            return dict(row) if row else None
        finally:
            conn.close()


def delete_schedule(schedule_id: int) -> bool:
    with _DB_LOCK:
        conn = get_conn()
        try:
            cur = conn.execute("DELETE FROM schedules WHERE id = ?", (schedule_id,))
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()


def toggle_image_review_hide(image_id: int, hide: int | bool | None = None) -> dict[str, Any]:
    with _DB_LOCK:
        conn = get_conn()
        try:
            row = conn.execute("SELECT id, hide_review FROM images WHERE id = ?", (image_id,)).fetchone()
            if not row:
                raise ValueError(f"Gambar dengan id {image_id} tidak ditemukan.")
            current_hide = row["hide_review"] or 0
            if hide is None:
                new_hide = 0 if current_hide else 1
            else:
                new_hide = 1 if hide in (True, 1, "1", "true", "True") else 0

            conn.execute(
                "UPDATE images SET hide_review = ?, updated_at = ? WHERE id = ?",
                (new_hide, now_iso(), image_id),
            )
            conn.commit()
            return {"id": image_id, "hide_review": new_hide}
        finally:
            conn.close()



