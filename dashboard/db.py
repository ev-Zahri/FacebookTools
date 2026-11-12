"""Local SQLite storage layer for Shopee Organic Empathy Caption Studio."""

from __future__ import annotations

import hashlib
import json
import re
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

DASHBOARD_DIR = Path(__file__).resolve().parent
DATA_DIR = DASHBOARD_DIR / "data"
DB_PATH = DATA_DIR / "captions.db"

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
                """
            )

            # Safe schema migration for existing captions.db files
            cap_cols = {r["name"] for r in conn.execute("PRAGMA table_info(captions)").fetchall()}
            if "batch_scope" not in cap_cols:
                conn.execute("ALTER TABLE captions ADD COLUMN batch_scope TEXT DEFAULT 'per_image'")
            if "review_ref" not in cap_cols:
                conn.execute("ALTER TABLE captions ADD COLUMN review_ref TEXT DEFAULT ''")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_captions_scope ON captions(batch_scope)")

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


def upsert_product_and_merge_reviews(
    product_name: str,
    description: str,
    reviews: list[dict[str, Any]],
) -> tuple[int, int]:
    """Insert or merge reviews for identical Shopee products. Returns (product_id, new_reviews_added)."""
    key = normalize_product_key(product_name)
    topic = clean_product_topic(product_name)
    ts = now_iso()

    def review_sig(r: dict[str, Any]) -> str:
        rid = str(r.get("id") or "").strip()
        if rid:
            return f"id:{rid}"
        author = str(r.get("author") or "").strip().lower()
        date = str(r.get("date") or "").strip().lower()
        comment = str(r.get("comment") or "").strip().lower()[:120]
        return f"sig:{author}|{date}|{comment}"

    with _DB_LOCK:
        conn = get_conn()
        try:
            row = conn.execute("SELECT * FROM products WHERE product_key = ?", (key,)).fetchone()
            if row:
                existing_reviews = json.loads(row["reviews_json"] or "[]")
                seen = {review_sig(r) for r in existing_reviews}
                added = 0
                for r in reviews:
                    sig = review_sig(r)
                    if sig not in seen:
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
                sig = review_sig(r)
                if sig not in seen:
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
) -> int:
    """Save generated captions into SQLite and mark image done if image_id provided."""
    ts = now_iso()
    with _DB_LOCK:
        conn = get_conn()
        try:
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
                        image_id,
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

            if image_id is not None and inserted > 0:
                conn.execute(
                    "UPDATE images SET caption_status = 'done', last_error = '', updated_at = ? WHERE id = ?",
                    (ts, image_id),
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


