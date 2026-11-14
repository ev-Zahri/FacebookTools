"""Local HTTP Server, Importer, AI Dual-Pipeline & Batch Queue Worker for Caption Studio."""

from __future__ import annotations

import argparse
import base64
import csv
import io
import json
import mimetypes
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

# Ensure compatibility with pythonw.exe (where sys.stdout / sys.stderr are None)
if sys.stdout is None:
    sys.stdout = open(os.devnull, "w", encoding="utf-8")
if sys.stderr is None:
    sys.stderr = open(os.devnull, "w", encoding="utf-8")

import db

IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp"}

PROVIDER_ENDPOINTS = {
    "nvidia": "https://integrate.api.nvidia.com/v1/chat/completions",
    "openai": "https://api.openai.com/v1/chat/completions",
    "deepseek": "https://api.deepseek.com/chat/completions",
}


# ---------------------------------------------------------------------------
# AI Prompting, Zero-Selling Helpers & Resilient JSON Parser
# ---------------------------------------------------------------------------

def decommercialize_text(text: str) -> str:
    """Strip marketplace / commercial buzzwords from review snippets before prompting."""
    if not text:
        return ""
    cleaned = re.sub(
        r"\b(shopee|tokopedia|lazada|tiktok\s*shop|seller|penjual|toko|checkout|co|order|"
        r"diskon|promo|cod|gratis\s*ongkir|link|bintang\s*\d|recommended|recomended)\b",
        "",
        text,
        flags=re.IGNORECASE,
    )
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned


def build_review_context(reviews: list[dict[str, Any]], specific_review: str = "") -> str:
    snippets: list[str] = []
    if specific_review and specific_review.strip():
        s = decommercialize_text(specific_review.strip())
        if s:
            snippets.append(f"- Pengalaman langsung: {s[:240]}")

    for r in reviews[:12]:
        cmt = decommercialize_text(str(r.get("comment") or ""))
        if len(cmt) >= 8:
            snippets.append(f"- {cmt[:200]}")
        if len(snippets) >= 6:
            break

    return "\n".join(snippets) if snippets else "- Momen keseharian sederhana di rumah bersama keluarga."


def strip_thinking_and_markdown(raw_text: str) -> str:
    text = raw_text.strip()
    text = re.sub(r"<think>[\s\S]*?</think>", "", text, flags=re.IGNORECASE).strip()
    if "<think>" in text.lower():
        parts = re.split(r"</think>", text, flags=re.IGNORECASE)
        text = parts[-1].strip() if len(parts) > 1 else re.sub(r"<think>[\s\S]*", "", text, flags=re.IGNORECASE).strip()
    return text or raw_text


def parse_ai_angles_json(raw_text: str, requested_angles: list[dict[str, Any]], versions_per_angle: int) -> dict[str, list[str]]:
    """Resilient JSON parser that extracts {slug: [caption1, ...]} from LLM responses."""
    cleaned = strip_thinking_and_markdown(raw_text)
    candidates = [cleaned]

    for m in re.finditer(r"```(?:json)?\s*([\s\S]*?)\s*```", cleaned, flags=re.IGNORECASE):
        candidates.append(m.group(1).strip())

    first_brace = cleaned.find("{")
    last_brace = cleaned.rfind("}")
    if first_brace != -1 and last_brace > first_brace:
        candidates.append(cleaned[first_brace : last_brace + 1])

    parsed_obj: Any = None
    for cand in candidates:
        if not cand:
            continue
        attempt = cand.replace("\u201c", '"').replace("\u201d", '"').replace("\u2018", "'").replace("\u2019", "'")
        attempt = re.sub(r"//.*$", "", attempt, flags=re.MULTILINE)
        attempt = re.sub(r",\s*([}\]])", r"\1", attempt)
        try:
            parsed_obj = json.loads(attempt)
            break
        except Exception:
            continue

    result: dict[str, list[str]] = {a["slug"]: [] for a in requested_angles}

    def match_slug(key_str: str) -> str | None:
        kl = key_str.lower().strip()
        for a in requested_angles:
            if a["slug"].lower() == kl or a["name"].lower() == kl:
                return a["slug"]
        for a in requested_angles:
            if a["slug"].lower() in kl or kl in a["name"].lower():
                return a["slug"]
        return None

    if isinstance(parsed_obj, dict):
        # Unwrap {"angles": {...}} or {"data": {...}} if present
        inner = parsed_obj
        for wrapper in ("angles", "data", "result", "captions"):
            if isinstance(parsed_obj.get(wrapper), dict):
                inner = parsed_obj[wrapper]
                break

        for k, v in inner.items():
            slug = match_slug(str(k))
            if not slug:
                continue
            if isinstance(v, list):
                for item in v:
                    txt = str(item).strip()
                    if len(txt) > 5:
                        result[slug].append(txt)
            elif isinstance(v, str) and len(v.strip()) > 5:
                result[slug].append(v.strip())

    # If model flattened output or failed JSON slightly, fallback to extracting quoted/numbered lines
    total_found = sum(len(v) for v in result.values())
    if total_found == 0 and requested_angles:
        lines = [
            re.sub(r"^(?:[-*•]|\d+[.)])\s*", "", ln).strip().strip('"')
            for ln in cleaned.splitlines()
            if len(ln.strip()) > 20 and not ln.strip().startswith(("{", "}", "[", "]"))
        ]
        if lines:
            idx = 0
            for a in requested_angles:
                for _ in range(versions_per_angle):
                    if idx < len(lines):
                        result[a["slug"]].append(lines[idx])
                        idx += 1

    # Trim each angle to at most versions_per_angle (if model returned extra)
    for slug in result:
        result[slug] = result[slug][:versions_per_angle]

    if sum(len(v) for v in result.values()) == 0:
        raise ValueError(f"Format respons AI tidak dapat diparse ke angle JSON. Cuplikan: {cleaned[:140]}")

    return result


def call_openai_compatible_chat(
    endpoint: str,
    api_key: str,
    model: str,
    messages: list[dict[str, Any]],
    max_tokens: int = 2048,
    temperature: float = 0.75,
    max_retries: int = 3,
    json_mode: bool = False,
) -> str:
    payload: dict[str, Any] = {
        "model": model,
        "messages": messages,
        "temperature": temperature,
        "top_p": 0.9,
        "max_tokens": max_tokens,
        "stream": False,
    }
    if json_mode:
        payload["response_format"] = {"type": "json_object"}

    body_bytes = json.dumps(payload).encode("utf-8")
    headers = {
        "Content-Type": "application/json",
        "Authorization": f"Bearer {api_key.strip()}",
        "User-Agent": "ShopeeCaptionStudio/1.0",
    }

    last_err = ""
    for attempt in range(max_retries + 1):
        req = urllib.request.Request(endpoint, data=body_bytes, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=90) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                choice = (data.get("choices") or [{}])[0]
                msg = choice.get("message") or {}
                content = msg.get("content") or msg.get("reasoning_content") or choice.get("text") or ""
                if not str(content).strip():
                    raise ValueError(f"Respons AI kosong (finish_reason={choice.get('finish_reason')})")
                return str(content)
        except urllib.error.HTTPError as e:
            err_body = ""
            try:
                err_body = e.read().decode("utf-8", errors="replace")
            except Exception:
                pass
            last_err = f"HTTP {e.code}: {err_body[:240]}"
            if e.code in (429, 500, 502, 503, 504) and attempt < max_retries:
                time.sleep(min(20, 2 * (2 ** attempt)))
                continue
            if e.code == 400 and json_mode:
                # Retry once without response_format if endpoint rejects json_object
                payload.pop("response_format", None)
                body_bytes = json.dumps(payload).encode("utf-8")
                json_mode = False
                continue
            raise RuntimeError(last_err)
        except Exception as e:
            last_err = str(e)
            if attempt < max_retries:
                time.sleep(2 * (attempt + 1))
                continue
            raise RuntimeError(last_err)

    raise RuntimeError(last_err or "Gagal menghubungi AI API.")


def resolve_endpoint(settings: dict[str, str]) -> str:
    provider = settings.get("provider", "nvidia")
    if provider == "custom" and settings.get("endpoint"):
        return settings["endpoint"].strip()
    return PROVIDER_ENDPOINTS.get(provider, settings.get("endpoint") or PROVIDER_ENDPOINTS["nvidia"])


def extract_visual_summary(image_row: dict[str, Any], clean_topic: str, settings: dict[str, str]) -> str:
    """Step 1 of Two-Step Visual Pipeline: extract non-commercial visual scene and cache to DB."""
    file_path = Path(image_row["file_path"])
    if not file_path.exists():
        raise FileNotFoundError(f"File gambar tidak ditemukan di disk: {file_path}")

    mime, _ = mimetypes.guess_type(str(file_path))
    if not mime or not mime.startswith("image/"):
        mime = "image/jpeg"

    raw_bytes = file_path.read_bytes()
    b64 = base64.b64encode(raw_bytes).decode("ascii")
    data_uri = f"data:{mime};base64,{b64}"

    endpoint = resolve_endpoint(settings)
    api_key = settings.get("api_key", "")
    vision_model = settings.get("vision_model") or "meta/llama-3.2-90b-vision-instruct"
    max_retries = int(settings.get("max_retries") or 3)

    prompt = (
        f"Amati foto ini (objek berkaitan dengan: {clean_topic}).\n"
        "Deskripsikan secara singkat (2-3 kalimat bahasa Indonesia) apa saja detail visual nyata dan suasana humanis "
        "yang terlihat di foto (misal: posisi benda, latar meja/dapur/lantai rumah, kemasan sederhana, pencahayaan, tangan yang memegang).\n"
        "ATURAN KETAT:\n"
        "- ABAIKAN logo toko, merek, resi, stiker harga, atau tulisan promosi jika ada.\n"
        "- Fokus pada nuansa kehidupan nyata sehari-hari yang hangat dan apa adanya.\n"
        "- Jangan tulis caption promosi, cukup deskripsi visual singkat."
    )

    messages = [
        {
            "role": "user",
            "content": [
                {"type": "text", "text": prompt},
                {"type": "image_url", "image_url": {"url": data_uri}},
            ],
        }
    ]

    summary = call_openai_compatible_chat(
        endpoint=endpoint,
        api_key=api_key,
        model=vision_model,
        messages=messages,
        max_tokens=320,
        temperature=0.4,
        max_retries=max_retries,
        json_mode=False,
    )
    summary_clean = strip_thinking_and_markdown(summary).strip()

    with db._DB_LOCK:
        conn = db.get_conn()
        try:
            conn.execute(
                "UPDATE images SET visual_summary = ?, visual_status = 'done', updated_at = ? WHERE id = ?",
                (summary_clean, db.now_iso(), image_row["id"]),
            )
            conn.commit()
        finally:
            conn.close()

    return summary_clean


def generate_captions_for_context(
    product_row: dict[str, Any],
    image_row: dict[str, Any] | None,
    mode: str,
    angles: list[dict[str, Any]],
    versions_per_angle: int,
    settings: dict[str, str],
    review_override: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """Run Text-Only or Two-Step Visual pipeline with auto-chunking and Zero-Selling guard."""
    api_key = settings.get("api_key", "").strip()
    if not api_key:
        raise ValueError("API Key AI belum diatur pada menu Pengaturan.")

    if not angles:
        raise ValueError("Minimal 1 angle harus diaktifkan.")

    endpoint = resolve_endpoint(settings)
    text_model = settings.get("text_model") or "meta/llama-3.3-70b-instruct"
    max_retries = int(settings.get("max_retries") or 3)
    custom_rules = (settings.get("custom_rules") or "").strip()

    visual_summary = ""
    if mode == "two_step_visual":
        if not image_row:
            raise ValueError("Mode Two-Step Visual memerlukan gambar target.")
        if image_row.get("visual_status") == "done" and (image_row.get("visual_summary") or "").strip():
            visual_summary = image_row["visual_summary"].strip()
        else:
            visual_summary = extract_visual_summary(image_row, product_row["clean_topic"], settings)

    reviews = json.loads(product_row.get("reviews_json") or "[]")
    if review_override:
        specific_review = str(review_override.get("comment") or "")
        review_context = build_review_context([], specific_review)
    else:
        specific_review = image_row.get("review_text", "") if image_row else ""
        review_context = build_review_context(reviews, specific_review)

    # Auto-chunk angles if total requested captions > 12 to avoid output truncation
    max_captions_per_call = 12
    angles_per_chunk = max(1, max_captions_per_call // max(1, versions_per_angle))
    chunks = [angles[i : i + angles_per_chunk] for i in range(0, len(angles), angles_per_chunk)]

    all_entries: list[dict[str, Any]] = []
    json_mode = settings.get("provider") in ("openai", "deepseek")

    for chunk in chunks:
        angle_spec = "\n".join(
            f'- key "{a["slug"]}" ({a["name"]}): {a["instruction"]}' for a in chunk
        )
        example_keys = ",\n  ".join(
            f'"{a["slug"]}": [' + ", ".join(f'"Teks caption versi {v+1}"' for v in range(versions_per_angle)) + "]"
            for a in chunk
        )

        visual_block = (
            f"\nDetail Visual Foto Nyata:\n{visual_summary}\n"
            if visual_summary
            else "\n(Mode Text-Only: bangun cerita murni dari konteks keseharian objek & emosi pengalaman pembeli)\n"
        )

        extra_rule_line = f"\n- Instruksi tambahan user: {custom_rules}" if custom_rules else ""

        system_prompt = (
            "Kamu adalah penulis status Facebook organik asal Indonesia yang hangat, membumi, dan penuh empati. "
            "Tugasmu membuat postingan SIMPATI / CERITA KEHIDUPAN SEHARI-HARI, BUKAN iklan atau promosi produk. "
            "Keluarkan HANYA objek JSON valid tanpa markdown fence, tanpa tag <think>, tanpa teks pengantar."
        )

        user_prompt = (
            f"Konteks Objek Keseharian (bukan untuk dipromosikan): {product_row['clean_topic']}\n"
            f"{visual_block}\n"
            f"Nuansa & Situasi Kemanusiaan dari Pengalaman Nyata:\n{review_context}\n\n"
            f"Buat masing-masing TEPAT {versions_per_angle} versi caption unik untuk setiap angle berikut:\n"
            f"{angle_spec}\n\n"
            "ATURAN WAJIB (ZERO-SELLING RULE):\n"
            "1. DILARANG KERAS menyebut nama toko, merek, Shopee, harga, diskon, promo, 'beli', 'checkout', 'order', 'link', atau ajakan transaksi apa pun.\n"
            "2. Jangan menyebut ukuran/berat SKU (misal 500gr) — tuliskan sealami obrolan orang biasa di Facebook.\n"
            "3. Sudut pandang orang pertama (aku/saya/kita). Bahasa Indonesia santai-santun yang tulus, bukan bahasa artikel/robot.\n"
            "4. Panjang 2–5 kalimat per caption dengan jeda baris seperlunya. Maksimal 1 emoji halus (atau tanpa emoji).\n"
            f"5. Setiap versi dalam 1 angle harus terasa berbeda susunan kalimat dan pembukanya.{extra_rule_line}\n\n"
            f"Format JSON output wajib persis menggunakan key slug di bawah:\n{{\n  {example_keys}\n}}"
        )

        raw = call_openai_compatible_chat(
            endpoint=endpoint,
            api_key=api_key,
            model=text_model,
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            max_tokens=3072,
            temperature=0.8,
            max_retries=max_retries,
            json_mode=json_mode,
        )

        parsed_map = parse_ai_angles_json(raw, chunk, versions_per_angle)
        for ang in chunk:
            variants = parsed_map.get(ang["slug"], [])
            for idx, txt in enumerate(variants, start=1):
                all_entries.append(
                    {
                        "angle_slug": ang["slug"],
                        "angle_name": ang["name"],
                        "version_no": idx,
                        "caption_text": txt,
                    }
                )

    return all_entries


# ---------------------------------------------------------------------------
# Folder Importer (Supports scanning 10k+ downloaded Shopee folders quickly)
# ---------------------------------------------------------------------------

def import_from_disk_folder(root_folder_str: str) -> dict[str, Any]:
    root_path = Path(root_folder_str.strip().strip('"'))
    if not root_path.exists() or not root_path.is_dir():
        raise FileNotFoundError(f"Folder tidak ditemukan: {root_path}")

    meta_files = list(root_path.rglob("metadata.json"))
    products_processed = 0
    new_reviews_total = 0
    new_images_total = 0
    skipped_duplicate_images = 0
    errors: list[str] = []

    if meta_files:
        for meta_file in meta_files:
            try:
                data = json.loads(meta_file.read_text(encoding="utf-8"))
                product_name = (data.get("productName") or meta_file.parent.name or "Produk Shopee").strip()
                desc = (data.get("productDescription") or "").strip()
                reviews = data.get("reviews") or []

                product_id, added_reviews = db.upsert_product_and_merge_reviews(product_name, desc, reviews)
                products_processed += 1
                new_reviews_total += added_reviews

                # Map saved filenames to review author & comment
                file_meta_map: dict[str, tuple[str, str]] = {}
                for r in reviews:
                    author = str(r.get("author") or "")
                    comment = str(r.get("comment") or "")
                    for fn in r.get("savedImageFiles") or []:
                        file_meta_map[Path(fn).name.lower()] = (author, comment)

                # Index all local image files inside meta_file.parent recursively
                # Standardize: copy & convert to .webp, compress < 200KB, rename {product_id}_{nanoid}.webp
                for p in meta_file.parent.rglob("*"):
                    if p.is_file() and p.suffix.lower() in IMAGE_EXTENSIONS:
                        author, comment = file_meta_map.get(p.name.lower(), ("", ""))
                        try:
                            proc = db.process_and_save_webp(p, prefix=str(product_id))
                            inserted, _ = db.insert_processed_image_if_new(
                                product_id=product_id,
                                file_hash=proc["file_hash"],
                                file_path=proc["file_path"],
                                file_name=proc["file_name"],
                                file_size=proc["file_size"],
                                review_author=author,
                                review_text=comment,
                            )
                            if inserted:
                                new_images_total += 1
                            else:
                                skipped_duplicate_images += 1
                        except Exception as img_err:
                            errors.append(f"{p.name}: {img_err}")
            except Exception as e:
                errors.append(f"{meta_file}: {e}")
    else:
        # Folder without metadata.json: create/merge product using folder name and index all images
        product_name = root_path.name
        product_id, _ = db.upsert_product_and_merge_reviews(product_name, "", [])
        products_processed = 1
        for p in root_path.rglob("*"):
            if p.is_file() and p.suffix.lower() in IMAGE_EXTENSIONS:
                try:
                    proc = db.process_and_save_webp(p, prefix=str(product_id))
                    inserted, _ = db.insert_processed_image_if_new(
                        product_id=product_id,
                        file_hash=proc["file_hash"],
                        file_path=proc["file_path"],
                        file_name=proc["file_name"],
                        file_size=proc["file_size"],
                        review_author="",
                        review_text="",
                    )
                    if inserted:
                        new_images_total += 1
                    else:
                        skipped_duplicate_images += 1
                except Exception as img_err:
                    errors.append(f"{p.name}: {img_err}")

    return {
        "scanned_folder": str(root_path),
        "metadata_files_found": len(meta_files),
        "products_processed": products_processed,
        "new_reviews_added": new_reviews_total,
        "new_images_indexed": new_images_total,
        "duplicate_images_skipped": skipped_duplicate_images,
        "errors": errors[:10],
    }


# ---------------------------------------------------------------------------
# Background Batch Queue Worker (Resumable, Rate-Limit Safe)
# ---------------------------------------------------------------------------

class BatchQueueManager:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._state = "idle"  # idle | running | paused | stopped
        self._job_id: int | None = None
        self._thread: threading.Thread | None = None
        self._logs: list[str] = []

    def _log(self, msg: str) -> None:
        stamp = time.strftime("%H:%M:%S")
        with self._lock:
            self._logs.append(f"[{stamp}] {msg}")
            if len(self._logs) > 80:
                self._logs = self._logs[-80:]

    def get_status(self) -> dict[str, Any]:
        with self._lock:
            job_data = None
            if self._job_id:
                conn = db.get_conn()
                try:
                    row = conn.execute("SELECT * FROM jobs WHERE id = ?", (self._job_id,)).fetchone()
                    if row:
                        job_data = dict(row)
                finally:
                    conn.close()
            else:
                conn = db.get_conn()
                try:
                    row = conn.execute("SELECT * FROM jobs ORDER BY id DESC LIMIT 1").fetchone()
                    if row:
                        job_data = dict(row)
                finally:
                    conn.close()

            return {
                "worker_state": self._state,
                "job": job_data,
                "logs": list(self._logs),
            }

    def start(
        self,
        mode: str,
        product_id: int | None,
        target_filter: str,
        versions_per_angle: int,
        angle_ids: list[int] | None,
        scope: str = "per_image",
    ) -> dict[str, Any]:
        with self._lock:
            if self._state == "running":
                raise RuntimeError("Batch queue sedang berjalan.")

            settings = db.get_settings()
            if not settings.get("api_key", "").strip():
                raise ValueError("API Key belum diisi. Simpan API Key di tab Pengaturan terlebih dahulu.")

            all_angles = db.get_angles(active_only=True)
            if angle_ids:
                selected_angles = [a for a in all_angles if a["id"] in angle_ids]
            else:
                selected_angles = all_angles
            if not selected_angles:
                raise ValueError("Tidak ada angle aktif yang dipilih.")

            if mode == "text_only" and scope in ("per_product", "per_review"):
                effective_scope = scope
            else:
                effective_scope = "per_image"

            conn = db.get_conn()
            try:
                target_items: list[Any] = []
                if effective_scope == "per_product":
                    if product_id:
                        if target_filter != "all":
                            rows = conn.execute(
                                """
                                SELECT id FROM products
                                WHERE id = ?
                                  AND id NOT IN (SELECT DISTINCT product_id FROM captions WHERE batch_scope = 'per_product')
                                """,
                                (product_id,),
                            ).fetchall()
                        else:
                            rows = conn.execute("SELECT id FROM products WHERE id = ?", (product_id,)).fetchall()
                    else:
                        if target_filter != "all":
                            rows = conn.execute(
                                """
                                SELECT id FROM products
                                WHERE id NOT IN (SELECT DISTINCT product_id FROM captions WHERE batch_scope = 'per_product')
                                ORDER BY id ASC
                                """
                            ).fetchall()
                        else:
                            rows = conn.execute("SELECT id FROM products ORDER BY id ASC").fetchall()
                    target_items = [r["id"] for r in rows]
                    if not target_items:
                        if target_filter != "all":
                            raise ValueError("Semua produk sudah memiliki caption (per_product). Gunakan filter 'Semua Ulang' jika ingin generate lagi.")
                        raise ValueError("Tidak ada produk di database.")
                elif effective_scope == "per_review":
                    if product_id:
                        prows = conn.execute("SELECT id, reviews_json FROM products WHERE id = ?", (product_id,)).fetchall()
                    else:
                        prows = conn.execute("SELECT id, reviews_json FROM products ORDER BY id ASC").fetchall()

                    existing_refs: set[tuple[int, str]] = set()
                    if target_filter != "all":
                        ref_rows = conn.execute(
                            "SELECT DISTINCT product_id, review_ref FROM captions WHERE batch_scope = 'per_review' AND review_ref != ''"
                        ).fetchall()
                        for r in ref_rows:
                            raw_ref = r["review_ref"]
                            fp = db.compute_review_fingerprint(raw_ref)
                            if fp:
                                existing_refs.add((r["product_id"], fp))
                            existing_refs.add((r["product_id"], raw_ref))

                    skipped_reviews_count = 0
                    for pr in prows:
                        reviews = json.loads(pr["reviews_json"] or "[]")
                        for rev in reviews:
                            cmt = str(rev.get("comment") or "").strip()
                            if len(cmt) < 4:
                                continue
                            fp = db.compute_review_fingerprint(rev)
                            if not fp:
                                continue
                            if target_filter != "all" and (pr["id"], fp) in existing_refs:
                                skipped_reviews_count += 1
                                continue
                            target_items.append({"product_id": pr["id"], "review": rev, "review_ref": fp})

                    if not target_items:
                        if skipped_reviews_count > 0:
                            raise ValueError(f"Semua ({skipped_reviews_count}) ulasan sudah memiliki caption. Tidak ada ulasan baru.")
                        raise ValueError("Tidak ada ulasan baru yang memenuhi kriteria antrean.")
                else:
                    if target_filter == "failed":
                        status_cond = "caption_status = 'failed'"
                    elif target_filter == "all":
                        status_cond = "1=1"
                    else:
                        status_cond = "caption_status IN ('pending', 'failed')"

                    params: list[Any] = []
                    prod_cond = ""
                    if product_id:
                        prod_cond = "AND product_id = ?"
                        params.append(product_id)

                    rows = conn.execute(
                        f"SELECT id FROM images WHERE {status_cond} {prod_cond} ORDER BY id ASC",
                        params,
                    ).fetchall()
                    target_items = [r["id"] for r in rows]

                    if not target_items:
                        raise ValueError("Tidak ada gambar yang memenuhi kriteria antrean.")

                ts = db.now_iso()
                cfg = {
                    "mode": mode,
                    "scope": effective_scope,
                    "product_id": product_id,
                    "target_filter": target_filter,
                    "versions_per_angle": versions_per_angle,
                    "angle_slugs": [a["slug"] for a in selected_angles],
                }
                cur = conn.execute(
                    """
                    INSERT INTO jobs (mode, status, total_items, processed_items, success_items, failed_items, config_json, last_message, started_at, updated_at)
                    VALUES (?, 'running', ?, 0, 0, 0, ?, 'Memulai antrean batch...', ?, ?)
                    """,
                    (mode, len(target_items), json.dumps(cfg), ts, ts),
                )
                conn.commit()
                self._job_id = int(cur.lastrowid)
            finally:
                conn.close()

            self._state = "running"
            self._logs = []
            unit_label = "produk" if effective_scope == "per_product" else ("ulasan" if effective_scope == "per_review" else "gambar")
            self._log(f"Batch #{self._job_id} dimulai ({len(target_items)} {unit_label}, mode={mode}, scope={effective_scope}).")
            self._thread = threading.Thread(
                target=self._run_worker,
                args=(self._job_id, target_items, mode, selected_angles, versions_per_angle, effective_scope),
                daemon=True,
            )
            self._thread.start()
            return self.get_status()

    def pause(self) -> dict[str, Any]:
        with self._lock:
            if self._state == "running":
                self._state = "paused"
                self._update_job_status("paused", "Antrean dijeda oleh user.")
                self._log("Antrean dijeda.")
        return self.get_status()

    def resume(self) -> dict[str, Any]:
        with self._lock:
            if self._state == "paused":
                self._state = "running"
                self._update_job_status("running", "Antrean dilanjutkan.")
                self._log("Antrean dilanjutkan.")
        return self.get_status()

    def stop(self) -> dict[str, Any]:
        with self._lock:
            if self._state in ("running", "paused"):
                self._state = "stopped"
                self._update_job_status("stopped", "Antrean dihentikan oleh user.")
                self._log("Antrean dihentikan.")
        return self.get_status()

    def _update_job_status(self, status: str, msg: str) -> None:
        if not self._job_id:
            return
        with db._DB_LOCK:
            conn = db.get_conn()
            try:
                conn.execute(
                    "UPDATE jobs SET status = ?, last_message = ?, updated_at = ? WHERE id = ?",
                    (status, msg, db.now_iso(), self._job_id),
                )
                conn.commit()
            finally:
                conn.close()

    def _process_one_image(
        self,
        job_id: int,
        image_id: int,
        mode: str,
        angles: list[dict[str, Any]],
        versions_per_angle: int,
        settings: dict[str, str],
    ) -> None:
        with db._DB_LOCK:
            conn = db.get_conn()
            try:
                img_row = conn.execute("SELECT * FROM images WHERE id = ?", (image_id,)).fetchone()
                if not img_row:
                    return
                prod_row = conn.execute("SELECT * FROM products WHERE id = ?", (img_row["product_id"],)).fetchone()
                if not prod_row:
                    return
                conn.execute(
                    "UPDATE images SET caption_status = 'processing', updated_at = ? WHERE id = ?",
                    (db.now_iso(), image_id),
                )
                conn.commit()
                img_dict = dict(img_row)
                prod_dict = dict(prod_row)
            finally:
                conn.close()

        delay_sec = max(0.0, int(settings.get("delay_ms") or 1200) / 1000.0)
        if delay_sec > 0:
            time.sleep(delay_sec)

        try:
            entries = generate_captions_for_context(
                product_row=prod_dict,
                image_row=img_dict,
                mode=mode,
                angles=angles,
                versions_per_angle=versions_per_angle,
                settings=settings,
            )
            model_used = settings.get("text_model") or "meta/llama-3.3-70b-instruct"
            db.save_generated_captions(
                product_id=prod_dict["id"],
                image_id=image_id,
                mode=mode,
                model_used=model_used,
                entries=entries,
                batch_scope="per_image",
            )
            with db._DB_LOCK:
                conn = db.get_conn()
                try:
                    conn.execute(
                        """
                        UPDATE jobs
                        SET processed_items = processed_items + 1,
                            success_items = success_items + 1,
                            last_message = ?,
                            updated_at = ?
                        WHERE id = ?
                        """,
                        (f"Selesai gambar #{image_id} ({len(entries)} caption)", db.now_iso(), job_id),
                    )
                    conn.commit()
                finally:
                    conn.close()
            self._log(f"OK gambar #{image_id} ({img_dict['file_name']}) -> {len(entries)} caption")
        except Exception as e:
            err_msg = str(e)[:300]
            with db._DB_LOCK:
                conn = db.get_conn()
                try:
                    conn.execute(
                        "UPDATE images SET caption_status = 'failed', last_error = ?, updated_at = ? WHERE id = ?",
                        (err_msg, db.now_iso(), image_id),
                    )
                    conn.execute(
                        """
                        UPDATE jobs
                        SET processed_items = processed_items + 1,
                            failed_items = failed_items + 1,
                            last_message = ?,
                            updated_at = ?
                        WHERE id = ?
                        """,
                        (f"Gagal gambar #{image_id}: {err_msg[:80]}", db.now_iso(), job_id),
                    )
                    conn.commit()
                finally:
                    conn.close()
            self._log(f"GAGAL gambar #{image_id}: {err_msg}")

    def _process_one_product(
        self,
        job_id: int,
        product_id: int,
        mode: str,
        angles: list[dict[str, Any]],
        versions_per_angle: int,
        settings: dict[str, str],
    ) -> None:
        conn = db.get_conn()
        try:
            prod_row = conn.execute("SELECT * FROM products WHERE id = ?", (product_id,)).fetchone()
            if not prod_row:
                return
            prod_dict = dict(prod_row)
        finally:
            conn.close()

        delay_sec = max(0.0, int(settings.get("delay_ms") or 1200) / 1000.0)
        if delay_sec > 0:
            time.sleep(delay_sec)

        try:
            entries = generate_captions_for_context(
                product_row=prod_dict,
                image_row=None,
                mode=mode,
                angles=angles,
                versions_per_angle=versions_per_angle,
                settings=settings,
            )
            model_used = settings.get("text_model") or ""
            db.save_generated_captions(
                product_id=product_id,
                image_id=None,
                mode=mode,
                model_used=model_used,
                entries=entries,
                batch_scope="per_product",
            )
            with db._DB_LOCK:
                conn = db.get_conn()
                try:
                    conn.execute(
                        """
                        UPDATE jobs
                        SET processed_items = processed_items + 1,
                            success_items = success_items + 1,
                            last_message = ?,
                            updated_at = ?
                        WHERE id = ?
                        """,
                        (f"Selesai produk #{product_id} ({len(entries)} caption)", db.now_iso(), job_id),
                    )
                    conn.commit()
                finally:
                    conn.close()
            self._log(f"OK produk #{product_id} ({prod_dict['clean_topic']}) -> {len(entries)} caption")
        except Exception as e:
            err_msg = str(e)[:300]
            with db._DB_LOCK:
                conn = db.get_conn()
                try:
                    conn.execute(
                        """
                        UPDATE jobs
                        SET processed_items = processed_items + 1,
                            failed_items = failed_items + 1,
                            last_message = ?,
                            updated_at = ?
                        WHERE id = ?
                        """,
                        (f"Gagal produk #{product_id}: {err_msg[:80]}", db.now_iso(), job_id),
                    )
                    conn.commit()
                finally:
                    conn.close()
            self._log(f"GAGAL produk #{product_id}: {err_msg}")

    def _process_one_review(
        self,
        job_id: int,
        review_item: dict[str, Any],
        mode: str,
        angles: list[dict[str, Any]],
        versions_per_angle: int,
        settings: dict[str, str],
    ) -> None:
        product_id = review_item["product_id"]
        review_obj = review_item["review"]
        review_ref = review_item["review_ref"]
        author = str(review_obj.get("author") or "Pengulas")

        conn = db.get_conn()
        try:
            prod_row = conn.execute("SELECT * FROM products WHERE id = ?", (product_id,)).fetchone()
            if not prod_row:
                return
            prod_dict = dict(prod_row)
        finally:
            conn.close()

        delay_sec = max(0.0, int(settings.get("delay_ms") or 1200) / 1000.0)
        if delay_sec > 0:
            time.sleep(delay_sec)

        try:
            entries = generate_captions_for_context(
                product_row=prod_dict,
                image_row=None,
                mode=mode,
                angles=angles,
                versions_per_angle=versions_per_angle,
                settings=settings,
                review_override=review_obj,
            )
            model_used = settings.get("text_model") or ""
            db.save_generated_captions(
                product_id=product_id,
                image_id=None,
                mode=mode,
                model_used=model_used,
                entries=entries,
                batch_scope="per_review",
                review_ref=review_ref,
                review_obj=review_obj,
            )
            with db._DB_LOCK:
                conn = db.get_conn()
                try:
                    conn.execute(
                        """
                        UPDATE jobs
                        SET processed_items = processed_items + 1,
                            success_items = success_items + 1,
                            last_message = ?,
                            updated_at = ?
                        WHERE id = ?
                        """,
                        (f"Selesai ulasan ({author}) -> {len(entries)} caption", db.now_iso(), job_id),
                    )
                    conn.commit()
                finally:
                    conn.close()
            self._log(f"OK ulasan [{author}] ({prod_dict['clean_topic']}) -> {len(entries)} caption")
        except Exception as e:
            err_msg = str(e)[:300]
            with db._DB_LOCK:
                conn = db.get_conn()
                try:
                    conn.execute(
                        """
                        UPDATE jobs
                        SET processed_items = processed_items + 1,
                            failed_items = failed_items + 1,
                            last_message = ?,
                            updated_at = ?
                        WHERE id = ?
                        """,
                        (f"Gagal ulasan [{author}]: {err_msg[:80]}", db.now_iso(), job_id),
                    )
                    conn.commit()
                finally:
                    conn.close()
            self._log(f"GAGAL ulasan [{author}]: {err_msg}")

    def _run_worker(
        self,
        job_id: int,
        target_ids: list[Any],
        mode: str,
        angles: list[dict[str, Any]],
        versions_per_angle: int,
        scope: str = "per_image",
    ) -> None:
        settings = db.get_settings()
        concurrency = max(1, min(4, int(settings.get("concurrency") or 2)))

        idx = 0
        total = len(target_ids)
        if scope == "per_product":
            worker_fn = self._process_one_product
        elif scope == "per_review":
            worker_fn = self._process_one_review
        else:
            worker_fn = self._process_one_image

        with ThreadPoolExecutor(max_workers=concurrency) as pool:
            while idx < total:
                with self._lock:
                    cur_state = self._state
                if cur_state == "stopped":
                    break
                if cur_state == "paused":
                    time.sleep(0.5)
                    continue

                batch = target_ids[idx : idx + concurrency]
                idx += len(batch)
                settings = db.get_settings()
                futures = [
                    pool.submit(
                        worker_fn,
                        job_id,
                        tid,
                        mode,
                        angles,
                        versions_per_angle,
                        settings,
                    )
                    for tid in batch
                ]
                for f in futures:
                    f.result()

        with self._lock:
            if self._state != "stopped":
                self._state = "idle"
                self._update_job_status("completed", "Batch selesai diproses.")
                self._log(f"Batch #{job_id} selesai.")
            else:
                self._state = "idle"


BATCH_MANAGER = BatchQueueManager()


# ---------------------------------------------------------------------------
# HTTP Request Handler
# ---------------------------------------------------------------------------

class DashboardHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:
        # Quiet normal static/poll logs to keep terminal clean
        pass

    def _send_json(self, code: int, payload: Any) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def _send_bytes(self, code: int, content_type: str, data: bytes, extra_headers: dict[str, str] | None = None) -> None:
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def _read_json_body(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        qs = urllib.parse.parse_qs(parsed.query)

        def q1(key: str, default: str = "") -> str:
            vals = qs.get(key)
            return vals[0] if vals else default

        def qint(key: str, default: int | None = None) -> int | None:
            v = q1(key)
            if not v:
                return default
            try:
                return int(v)
            except ValueError:
                return default

        try:
            # --- Static Frontend ---
            if path in ("/", "/index.html"):
                data = (db.DASHBOARD_DIR / "index.html").read_bytes()
                return self._send_bytes(200, "text/html; charset=utf-8", data)
            if path == "/styles.css":
                data = (db.DASHBOARD_DIR / "styles.css").read_bytes()
                return self._send_bytes(200, "text/css; charset=utf-8", data)
            if path == "/app.js":
                data = (db.DASHBOARD_DIR / "app.js").read_bytes()
                return self._send_bytes(200, "application/javascript; charset=utf-8", data)

            # --- Stream local image on-demand ---
            if path == "/api/image":
                img_id = qint("id")
                if not img_id:
                    return self._send_json(400, {"error": "Missing id"})
                conn = db.get_conn()
                try:
                    row = conn.execute("SELECT file_path FROM images WHERE id = ?", (img_id,)).fetchone()
                finally:
                    conn.close()
                if not row:
                    return self._send_json(404, {"error": "Image not found"})
                fp = Path(row["file_path"])
                if not fp.exists():
                    return self._send_json(404, {"error": "File missing on disk"})
                mime, _ = mimetypes.guess_type(str(fp))
                return self._send_bytes(
                    200,
                    mime or "image/jpeg",
                    fp.read_bytes(),
                    {"Cache-Control": "public, max-age=3600"},
                )

            # --- API Endpoints ---
            if path == "/api/stats":
                return self._send_json(200, db.get_db_stats())

            if path == "/api/settings":
                return self._send_json(200, db.get_settings())

            if path == "/api/angles":
                return self._send_json(200, {"angles": db.get_angles()})

            if path == "/api/products":
                return self._send_json(200, {"products": db.get_products_with_stats()})

            if path == "/api/images":
                res = db.get_images_paginated(
                    page=qint("page", 1) or 1,
                    limit=qint("limit", 24) or 24,
                    product_id=qint("product_id"),
                    status=q1("status"),
                    search=q1("q"),
                    review_ref=q1("review_ref"),
                )
                return self._send_json(200, res)

            if path == "/api/captions":
                res = db.get_captions_paginated(
                    page=qint("page", 1) or 1,
                    limit=qint("limit", 24) or 24,
                    product_id=qint("product_id"),
                    angle_slug=q1("angle"),
                    mode=q1("mode"),
                    batch_scope=q1("batch_scope"),
                    usage_status=q1("usage_status"),
                    search=q1("q"),
                )
                return self._send_json(200, res)

            if path == "/api/jobs/status":
                return self._send_json(200, BATCH_MANAGER.get_status())

            if path == "/api/accounts":
                return self._send_json(200, {"accounts": db.get_accounts(status=q1("status"))})

            if path == "/api/schedules":
                return self._send_json(
                    200,
                    {
                        "schedules": db.get_schedules(
                            account_id=qint("account_id"),
                            date=q1("date"),
                            status=q1("status"),
                        )
                    },
                )

            if path == "/api/export":
                fmt = q1("format", "csv").lower()
                res = db.get_captions_paginated(
                    page=1,
                    limit=50000,
                    product_id=qint("product_id"),
                    angle_slug=q1("angle"),
                    mode=q1("mode"),
                    batch_scope=q1("batch_scope"),
                    usage_status=q1("usage_status"),
                    search=q1("q"),
                )
                items = res["items"]
                if fmt == "json":
                    raw = json.dumps(items, ensure_ascii=False, indent=2).encode("utf-8")
                    return self._send_bytes(
                        200,
                        "application/json; charset=utf-8",
                        raw,
                        {"Content-Disposition": 'attachment; filename="captions_export.json"'},
                    )
                if fmt == "txt":
                    lines = [
                        f"[{it['angle_name']} | v{it['version_no']} | {it.get('file_name') or 'text-only'}]\n{it['caption_text']}\n"
                        for it in items
                    ]
                    raw = "\n---\n".join(lines).encode("utf-8")
                    return self._send_bytes(
                        200,
                        "text/plain; charset=utf-8",
                        raw,
                        {"Content-Disposition": 'attachment; filename="captions_export.txt"'},
                    )
                # Default CSV
                buf = io.StringIO()
                writer = csv.writer(buf)
                writer.writerow(["id", "product_name", "file_name", "angle_name", "version_no", "pipeline_mode", "usage_status", "caption_text", "created_at"])
                for it in items:
                    writer.writerow([
                        it["id"],
                        it["product_name"],
                        it.get("file_name") or "",
                        it["angle_name"],
                        it["version_no"],
                        it["pipeline_mode"],
                        it["usage_status"],
                        it["caption_text"],
                        it["created_at"],
                    ])
                raw = ("\ufeff" + buf.getvalue()).encode("utf-8")
                return self._send_bytes(
                    200,
                    "text/csv; charset=utf-8",
                    raw,
                    {"Content-Disposition": 'attachment; filename="captions_export.csv"'},
                )

            return self._send_json(404, {"error": f"Endpoint not found: {path}"})
        except Exception as e:
            return self._send_json(500, {"error": str(e)})

    def do_POST(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        try:
            body = self._read_json_body()

            if path == "/api/import/scan-folder":
                folder = body.get("folder_path", "")
                if not folder.strip():
                    return self._send_json(400, {"error": "Path folder wajib diisi."})
                summary = import_from_disk_folder(folder)
                return self._send_json(200, summary)

            if path == "/api/import/metadata-json":
                # Direct JSON import for quick testing or metadata-only Text-Only usage
                product_name = (body.get("productName") or "Produk Shopee").strip()
                desc = (body.get("productDescription") or "").strip()
                reviews = body.get("reviews") or []
                product_id, added = db.upsert_product_and_merge_reviews(product_name, desc, reviews)
                return self._send_json(200, {"product_id": product_id, "new_reviews_added": added})

            if path == "/api/settings":
                saved = db.update_settings(body)
                return self._send_json(200, saved)

            if path == "/api/angles":
                name = (body.get("name") or "").strip()
                instruction = (body.get("instruction") or "").strip()
                if not name or not instruction:
                    return self._send_json(400, {"error": "Nama dan instruksi angle wajib diisi."})
                created = db.create_angle(name, instruction)
                return self._send_json(201, created)

            if path == "/api/angles/reset":
                return self._send_json(200, {"angles": db.reset_default_angles()})

            if path == "/api/accounts":
                name = (body.get("name") or "").strip()
                if not name:
                    return self._send_json(400, {"error": "Nama akun wajib diisi."})
                created = db.create_account(body)
                return self._send_json(201, created)

            if path == "/api/schedules":
                schedule_date = (body.get("schedule_date") or "").strip()
                if not schedule_date:
                    return self._send_json(400, {"error": "Tanggal jadwal wajib diisi (YYYY-MM-DD)."})
                created = db.create_schedule(body)
                return self._send_json(201, created)

            if path == "/api/images/toggle-review-hide":
                img_id = body.get("image_id")
                if not img_id:
                    return self._send_json(400, {"error": "image_id wajib diisi."})
                updated = db.toggle_image_review_hide(int(img_id), body.get("hide"))
                return self._send_json(200, updated)

            if path == "/api/captions/non-extract-text":
                topic = (body.get("topic") or "").strip()
                angles_map = body.get("angles_map") or {}
                instructions = (body.get("instructions") or "").strip()
                if not angles_map or not isinstance(angles_map, dict):
                    return self._send_json(400, {"error": "Format JSON tidak valid: angles_map wajib berupa objek dengan key per angle."})
                res = db.save_non_extract_captions(topic, angles_map, instructions)
                return self._send_json(200, res)

            if path == "/api/images/upload-non-extract":
                images_data = body.get("images") or []
                if not images_data or not isinstance(images_data, list):
                    return self._send_json(400, {"error": "Data gambar tidak valid: harus array of images."})
                import base64
                saved = []
                for it in images_data:
                    raw_b64 = it.get("data") or ""
                    if "," in raw_b64:
                        raw_b64 = raw_b64.split(",", 1)[1]
                    try:
                        img_bytes = base64.b64decode(raw_b64)
                        row = db.save_non_extract_image(img_bytes, it.get("name", ""))
                        saved.append(row)
                    except Exception as err:
                        pass
                return self._send_json(200, {"saved": saved, "count": len(saved)})

            if path == "/api/generate/single":
                mode = body.get("mode", "text_only")
                product_id = body.get("product_id")
                image_id = body.get("image_id")
                versions = max(1, min(10, int(body.get("versions_per_angle") or 3)))
                angle_ids = body.get("angle_ids")

                settings = db.get_settings()
                all_angles = db.get_angles(active_only=True)
                angles = [a for a in all_angles if a["id"] in angle_ids] if angle_ids else all_angles

                conn = db.get_conn()
                try:
                    img_row = None
                    if image_id:
                        r = conn.execute("SELECT * FROM images WHERE id = ?", (image_id,)).fetchone()
                        if not r:
                            return self._send_json(404, {"error": "Gambar tidak ditemukan."})
                        img_row = dict(r)
                        product_id = img_row["product_id"]

                    if not product_id:
                        return self._send_json(400, {"error": "Pilih produk atau gambar terlebih dahulu."})

                    pr = conn.execute("SELECT * FROM products WHERE id = ?", (product_id,)).fetchone()
                    if not pr:
                        return self._send_json(404, {"error": "Produk tidak ditemukan."})
                    prod_row = dict(pr)
                finally:
                    conn.close()

                entries = generate_captions_for_context(
                    product_row=prod_row,
                    image_row=img_row,
                    mode=mode,
                    angles=angles,
                    versions_per_angle=versions,
                    settings=settings,
                )
                model_used = settings.get("text_model") or ""
                saved_count = db.save_generated_captions(
                    product_id=prod_row["id"],
                    image_id=img_row["id"] if img_row else None,
                    mode=mode,
                    model_used=model_used,
                    entries=entries,
                    batch_scope="per_image" if img_row else "per_product",
                )
                # Reload updated visual_summary if any
                visual_summary = ""
                if img_row:
                    conn = db.get_conn()
                    try:
                        r2 = conn.execute("SELECT visual_summary FROM images WHERE id = ?", (img_row["id"],)).fetchone()
                        visual_summary = r2["visual_summary"] if r2 else ""
                    finally:
                        conn.close()

                return self._send_json(
                    200,
                    {
                        "saved_count": saved_count,
                        "visual_summary": visual_summary,
                        "entries": entries,
                    },
                )

            if path == "/api/jobs/start":
                status = BATCH_MANAGER.start(
                    mode=body.get("mode", "two_step_visual"),
                    product_id=body.get("product_id"),
                    target_filter=body.get("target_filter", "pending"),
                    versions_per_angle=max(1, min(10, int(body.get("versions_per_angle") or 3))),
                    angle_ids=body.get("angle_ids"),
                    scope=body.get("scope", "per_image"),
                )
                return self._send_json(200, status)

            if path == "/api/jobs/pause":
                return self._send_json(200, BATCH_MANAGER.pause())

            if path == "/api/jobs/resume":
                return self._send_json(200, BATCH_MANAGER.resume())

            if path == "/api/jobs/stop":
                return self._send_json(200, BATCH_MANAGER.stop())

            if path == "/api/database/clear":
                if BATCH_MANAGER.get_status()["worker_state"] != "idle":
                    return self._send_json(409, {"error": "Hentikan Batch Queue terlebih dahulu sebelum clear database."})
                scope = body.get("scope", "captions_only")
                stats = db.clear_database(scope)
                return self._send_json(200, {"ok": True, "scope": scope, "stats": stats})

            if path == "/api/server/shutdown":
                def _do_shutdown() -> None:
                    time.sleep(0.6)
                    try:
                        BATCH_MANAGER.stop()
                    except Exception:
                        pass
                    os._exit(0)

                threading.Thread(target=_do_shutdown, daemon=True).start()
                return self._send_json(200, {"ok": True, "message": "Server sedang dihentikan."})

            return self._send_json(404, {"error": f"Endpoint not found: {path}"})
        except Exception as e:
            return self._send_json(400, {"error": str(e)})

    def do_PATCH(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        try:
            body = self._read_json_body()

            if path.startswith("/api/angles/"):
                angle_id = int(path.rsplit("/", 1)[-1])
                updated = db.update_angle(angle_id, body)
                if not updated:
                    return self._send_json(404, {"error": "Angle not found"})
                return self._send_json(200, updated)

            if path.startswith("/api/products/"):
                prod_id = int(path.rsplit("/", 1)[-1])
                updated = db.update_product_topic(prod_id, body.get("clean_topic", ""))
                if not updated:
                    return self._send_json(404, {"error": "Product not found"})
                return self._send_json(200, updated)

            if path.startswith("/api/captions/"):
                cap_id = int(path.rsplit("/", 1)[-1])
                updated = db.update_caption(cap_id, body)
                if not updated:
                    return self._send_json(404, {"error": "Caption not found"})
                return self._send_json(200, updated)

            if path.startswith("/api/accounts/"):
                acc_id = int(path.rsplit("/", 1)[-1])
                updated = db.update_account(acc_id, body)
                if not updated:
                    return self._send_json(404, {"error": "Akun tidak ditemukan."})
                return self._send_json(200, updated)

            if path.startswith("/api/schedules/"):
                sch_id = int(path.rsplit("/", 1)[-1])
                updated = db.update_schedule(sch_id, body)
                if not updated:
                    return self._send_json(404, {"error": "Jadwal tidak ditemukan."})
                return self._send_json(200, updated)

            return self._send_json(404, {"error": f"Endpoint not found: {path}"})
        except Exception as e:
            return self._send_json(400, {"error": str(e)})

    def do_DELETE(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        try:
            if path.startswith("/api/angles/"):
                angle_id = int(path.rsplit("/", 1)[-1])
                ok = db.delete_angle(angle_id)
                return self._send_json(200 if ok else 404, {"ok": ok})

            if path.startswith("/api/captions/"):
                cap_id = int(path.rsplit("/", 1)[-1])
                ok = db.delete_caption(cap_id)
                return self._send_json(200 if ok else 404, {"ok": ok})

            if path.startswith("/api/accounts/"):
                acc_id = int(path.rsplit("/", 1)[-1])
                ok = db.delete_account(acc_id)
                return self._send_json(200 if ok else 404, {"ok": ok})

            if path.startswith("/api/schedules/"):
                sch_id = int(path.rsplit("/", 1)[-1])
                ok = db.delete_schedule(sch_id)
                return self._send_json(200 if ok else 404, {"ok": ok})

            return self._send_json(404, {"error": f"Endpoint not found: {path}"})
        except Exception as e:
            return self._send_json(400, {"error": str(e)})


def main() -> None:
    parser = argparse.ArgumentParser(description="Shopee Organic Empathy Caption Studio Server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()

    db.init_db()
    server = ThreadingHTTPServer((args.host, args.port), DashboardHandler)
    print(f"Shopee Caption Studio berjalan di http://{args.host}:{args.port}")
    print(f"Database SQLite: {db.DB_PATH}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nMenghentikan server...")
        BATCH_MANAGER.stop()
        server.server_close()


if __name__ == "__main__":
    main()
