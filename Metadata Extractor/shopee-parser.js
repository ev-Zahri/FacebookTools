// Pure DOM parser for Shopee Product Metadata and Reviews
// Designed strictly to match Shopee DOM structures without triggering anti-bot protections

(() => {
  function sanitizeFolderName(name) {
    if (!name) return "shopee_product";
    return (
      name
        .replace(/[/\\?%*:|"<>]/g, "-")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 80) || "shopee_product"
    );
  }

  function cleanShopeeImageUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== "string") return null;
    let url = rawUrl.trim();

    // Handle srcset: "url1 1x, url2 2x" -> pick first or best
    if (url.includes(" ") || url.includes(",")) {
      const candidates = url
        .split(",")
        .map((p) => p.trim().split(" ")[0])
        .filter(Boolean);
      url = candidates[0] || url;
    }

    if (url.startsWith("//")) url = "https:" + url;

    // Shopee image URLs typically match: https://...susercontent.com/file/<hash>
    const match = url.match(/(https?:\/\/[^/]*susercontent\.com\/file\/[^@_?#]+)/);
    if (match) {
      let clean = match[1];
      clean = clean.replace(/\.webp$/i, "");
      return clean;
    }

    // Strip @resize... and query parameters
    url = url.replace(/@resize.*$/, "").replace(/\.webp$/i, "").split("?")[0];
    if (/^https?:\/\//i.test(url)) return url;
    return null;
  }

  function extractProductName(doc = document) {
    // 1. Selector from deskripsi-produk.html: h1.auau1S inside .kG0FxG
    const h1Specific = doc.querySelector("h1.auau1S, .kG0FxG h1");
    if (h1Specific && h1Specific.textContent.trim()) {
      return h1Specific.textContent.trim();
    }

    // 2. Generic h1 in main content
    const anyH1 = doc.querySelector("h1");
    if (anyH1 && anyH1.textContent.trim()) {
      return anyH1.textContent.trim();
    }

    // 3. OpenGraph Title
    const ogTitle = doc.querySelector('meta[property="og:title"]');
    if (ogTitle && ogTitle.getAttribute("content")) {
      const title = ogTitle.getAttribute("content").trim();
      return title.replace(/\s*\|\s*Shopee.*$/i, "").trim();
    }

    // 4. Document Title fallback
    if (doc.title) {
      return doc.title.replace(/\s*\|\s*Shopee.*$/i, "").trim();
    }

    return "Produk Shopee";
  }

  function extractProductDescription(doc = document) {
    // 1. Structure from deskripsi-produk.html:
    // <section class="cDKs6x"><h2 class="nWDzia">Deskripsi Produk</h2><div class="RNeUsI"><div class="UBe8YR"><div><p class="KI8_Hj">...</p>
    const headings = Array.from(doc.querySelectorAll("h2, h3, .nWDzia, .UmZuAo"));
    const descHeading = headings.find((el) => /deskripsi\s*produk/i.test(el.textContent || ""));

    if (descHeading) {
      const section = descHeading.closest("section, div");
      if (section) {
        const paragraphs = Array.from(
          section.querySelectorAll(".UBe8YR p, .RNeUsI p, p.KI8_Hj, p")
        );
        if (paragraphs.length > 0) {
          const lines = paragraphs
            .map((p) => p.textContent.trim())
            .filter(Boolean);
          if (lines.length > 0) return lines.join("\n");
        }
        const descBox = section.querySelector(".UBe8YR, .RNeUsI");
        if (descBox) {
          const text = (descBox.innerText || descBox.textContent || "").trim();
          if (text) return text;
        }
      }
    }

    // 2. Direct selector fallback from classes
    const ubeDirect = doc.querySelector(".RNeUsI .UBe8YR, .UBe8YR");
    if (ubeDirect) {
      const paragraphs = Array.from(ubeDirect.querySelectorAll("p"));
      if (paragraphs.length > 0) {
        return paragraphs.map((p) => p.textContent.trim()).filter(Boolean).join("\n");
      }
      const text = (ubeDirect.innerText || ubeDirect.textContent || "").trim();
      if (text) return text;
    }

    // 3. Fallback meta description
    const metaDesc = doc.querySelector('meta[name="description"], meta[property="og:description"]');
    if (metaDesc && metaDesc.getAttribute("content")) {
      return metaDesc.getAttribute("content").trim();
    }

    return "";
  }

  function extractReviews(doc = document) {
    // Structure from ulasan-produk.html:
    // Container: .shopee-product-comment-list
    // Review item: .q2b7Oq with data-cmtid
    let items = Array.from(doc.querySelectorAll(".shopee-product-comment-list .q2b7Oq, .q2b7Oq"));
    if (items.length === 0) {
      items = Array.from(doc.querySelectorAll("[data-cmtid]"));
    }

    const reviews = [];

    items.forEach((item, index) => {
      const cmtid = item.getAttribute("data-cmtid") || String(index + 1);

      // Author name: .InK5kS (can be <a> or <div>)
      const authorEl = item.querySelector(".InK5kS, .d72He7 a, .d72He7 div");
      const author = authorEl ? authorEl.textContent.trim() : `Pengulas #${index + 1}`;

      // Date: .XYk98l
      const dateEl = item.querySelector(".XYk98l, .j5ucs4");
      const date = dateEl ? dateEl.textContent.trim() : "";

      // Star rating: count filled stars
      const solidStars = item.querySelectorAll(".icon-rating-solid, .YBGCRA").length;
      const rating = solidStars > 0 ? solidStars : 5;

      // Product variation / specifications: .meQyXP > div:first-child > div
      const variationItems = Array.from(
        item.querySelectorAll(".meQyXP > div:first-child > div")
      );
      const variation = variationItems
        .map((v) => v.textContent.trim())
        .filter(Boolean)
        .join(" | ");

      // Review comment note: .YNedDV
      const commentEl = item.querySelector(".YNedDV");
      // Use innerText to preserve multiple lines if present (e.g. sample review #4)
      const comment = commentEl
        ? (commentEl.innerText || commentEl.textContent || "").trim()
        : "";

      // Review images (handling multiple images per review):
      // Review photos are located in .rating-media-list / .ZBCPg1
      const imageSet = new Set();

      // 1. Look inside thumbnail wrappers (.rating-media-list__image-wrapper)
      const wrappers = Array.from(
        item.querySelectorAll(".rating-media-list__image-wrapper")
      );
      wrappers.forEach((w) => {
        // Skip video thumbnails (contain .rating-media-list__video-cover or <video>)
        if (w.querySelector(".rating-media-list__video-cover, video")) return;

        const img = w.querySelector("img");
        if (img) {
          const clean =
            cleanShopeeImageUrl(img.getAttribute("src")) ||
            cleanShopeeImageUrl(img.getAttribute("srcset"));
          if (clean) imageSet.add(clean);
        }
      });

      // 2. Look inside zoomed carousel items (.rating-media-list__zoomed-image-item)
      const zoomedImgs = Array.from(
        item.querySelectorAll("img.rating-media-list__zoomed-image-item")
      );
      zoomedImgs.forEach((img) => {
        const clean =
          cleanShopeeImageUrl(img.getAttribute("src")) ||
          cleanShopeeImageUrl(img.getAttribute("srcset"));
        if (clean) imageSet.add(clean);
      });

      // 3. Fallback: any images in .rating-media-list (excluding avatars)
      if (imageSet.size === 0) {
        const fallbackImgs = Array.from(
          item.querySelectorAll(".rating-media-list img, .ZBCPg1 img")
        );
        fallbackImgs.forEach((img) => {
          if (img.closest(".shopee-avatar, .kRbrbH")) return;
          const clean =
            cleanShopeeImageUrl(img.getAttribute("src")) ||
            cleanShopeeImageUrl(img.getAttribute("srcset"));
          if (clean) imageSet.add(clean);
        });
      }

      const images = Array.from(imageSet);

      reviews.push({
        index: index + 1,
        id: cmtid,
        author,
        date,
        rating,
        variation,
        comment,
        images,
      });
    });

    return reviews;
  }

  function parseAll(doc = document, pageUrl = "") {
    const productName = extractProductName(doc);
    const productDescription = extractProductDescription(doc);
    const reviews = extractReviews(doc);

    const folderName = sanitizeFolderName(productName);
    let totalImages = 0;

    // Attach planned file names to each image
    reviews.forEach((r, rIdx) => {
      r.savedImageFiles = [];
      r.images.forEach((_, imgIdx) => {
        const fileName = `review_${String(rIdx + 1).padStart(2, "0")}_img_${String(imgIdx + 1).padStart(2, "0")}.jpg`;
        r.savedImageFiles.push(fileName);
        totalImages++;
      });
    });

    return {
      success: true,
      productName,
      productDescription,
      pageUrl: pageUrl || (typeof window !== "undefined" ? window.location?.href || "" : ""),
      folderName,
      reviews,
      totalReviews: reviews.length,
      totalImages,
      extractedAt: new Date().toISOString(),
    };
  }

  function parseHtmlString(htmlString, pageUrl = "") {
    if (!htmlString || typeof htmlString !== "string") {
      throw new Error("HTML string kosong.");
    }
    const parser = new DOMParser();
    const doc = parser.parseFromString(htmlString, "text/html");
    return parseAll(doc, pageUrl);
  }

  function generateSummaryText(data) {
    const lines = [];
    lines.push("=".repeat(60));
    lines.push(`PRODUK : ${data.productName}`);
    lines.push("=".repeat(60));
    lines.push(`Tanggal Ekstrak : ${data.extractedAt || new Date().toLocaleString()}`);
    if (data.pageUrl) lines.push(`Sumber URL      : ${data.pageUrl}`);
    lines.push(`Total Ulasan    : ${data.totalReviews}`);
    lines.push(`Total Gambar    : ${data.totalImages}`);
    lines.push("");
    lines.push("DESKRIPSI PRODUK:");
    lines.push("-".repeat(60));
    lines.push(data.productDescription || "(Tidak ada deskripsi)");
    lines.push("");
    lines.push("=".repeat(60));
    lines.push("CATATAN & DETAIL ULASAN:");
    lines.push("=".repeat(60));

    data.reviews.forEach((r) => {
      lines.push("");
      lines.push(`[Ulasan #${r.index}]`);
      lines.push(`Pengulas : ${r.author}`);
      if (r.date) lines.push(`Tanggal  : ${r.date}`);
      lines.push(`Rating   : ${r.rating} / 5 Bintang`);
      if (r.variation) lines.push(`Variasi  : ${r.variation}`);
      lines.push(`Catatan  : ${r.comment ? r.comment : "(Tanpa catatan ulasan)"}`);
      if (r.images && r.images.length > 0) {
        lines.push(`Gambar (${r.images.length} file):`);
        r.images.forEach((url, i) => {
          const fn = r.savedImageFiles?.[i] || `img_${i + 1}.jpg`;
          lines.push(`  - ${fn} -> ${url}`);
        });
      } else {
        lines.push("Gambar   : (Tidak ada gambar)");
      }
      lines.push("-".repeat(40));
    });

    return lines.join("\n");
  }

  const ShopeeParser = {
    sanitizeFolderName,
    cleanShopeeImageUrl,
    extractProductName,
    extractProductDescription,
    extractReviews,
    parseAll,
    parseHtmlString,
    generateSummaryText,
  };

  if (typeof window !== "undefined") {
    window.ShopeeParser = ShopeeParser;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = ShopeeParser;
  }
})();

