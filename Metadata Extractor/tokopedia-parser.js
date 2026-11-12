// DOM parser for Tokopedia Product Metadata and Reviews
// Built against deskripsi-produk-tokopedia.html and ulasan-produk-tokopedia.html

(() => {
  function sanitizeFolderName(name) {
    if (!name) return "tokopedia_product";
    return (
      name
        .replace(/[/\\?%*:|"<>]/g, "-")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 80) || "tokopedia_product"
    );
  }

  function extractTextWithBreaks(el) {
    if (!el) return "";
    const clone = el.cloneNode(true);
    clone.querySelectorAll("br").forEach((br) => br.replaceWith("\n"));
    return (clone.textContent || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .join("\n");
  }

  function extractProductName(doc = document) {
    const pdpTitle = doc.querySelector('[data-testid="lblPDPDetailProductName"]');
    if (pdpTitle && pdpTitle.textContent.trim()) {
      return pdpTitle.textContent.trim();
    }

    const anyH1 = doc.querySelector("h1");
    if (anyH1 && anyH1.textContent.trim()) {
      return anyH1.textContent.trim();
    }

    const ogTitle = doc.querySelector('meta[property="og:title"]');
    if (ogTitle && ogTitle.getAttribute("content")) {
      return ogTitle.getAttribute("content").replace(/\s*\|\s*Tokopedia.*$/i, "").trim();
    }

    if (doc.title) {
      return doc.title.replace(/\s*\|\s*Tokopedia.*$/i, "").trim();
    }

    return "Produk Tokopedia";
  }

  function extractProductDescription(doc = document) {
    const parts = [];

    const infoItems = Array.from(doc.querySelectorAll('ul[data-testid="lblPDPInfoProduk"] li'));
    if (infoItems.length > 0) {
      const infoLines = infoItems
        .map((li) => li.textContent.replace(/\s+/g, " ").trim())
        .filter(Boolean);
      if (infoLines.length > 0) {
        parts.push(infoLines.join("\n"));
      }
    }

    const descEl = doc.querySelector('[data-testid="lblPDPDescriptionProduk"]');
    if (descEl) {
      const descText = extractTextWithBreaks(descEl);
      if (descText) parts.push(descText);
    }

    if (parts.length > 0) {
      return parts.join("\n\n");
    }

    const metaDesc = doc.querySelector('meta[name="description"], meta[property="og:description"]');
    if (metaDesc && metaDesc.getAttribute("content")) {
      return metaDesc.getAttribute("content").trim();
    }

    return "";
  }

  function cleanTokopediaImageUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== "string") return null;
    const url = rawUrl.trim();
    if (!url || url.startsWith("data:") || url.includes("default_v3-usrnophoto")) return null;
    // Preserve signed Tokopedia URLs intact (removing signature/query params causes 403)
    if (/^https?:\/\//i.test(url)) return url;
    if (url.startsWith("//")) return "https:" + url;
    return null;
  }

  function extractReviews(doc = document) {
    let items = Array.from(doc.querySelectorAll("section#review-feed article, #review-feed article"));
    if (items.length === 0) {
      // Fallback: collect articles containing lblItemUlasan or imgItemPhotoulasan
      const cand = new Set();
      doc.querySelectorAll('[data-testid="lblItemUlasan"], [data-testid="imgItemPhotoulasan"]').forEach((el) => {
        const art = el.closest("article");
        if (art) cand.add(art);
      });
      items = Array.from(cand);
    }

    const reviews = [];

    items.forEach((item, index) => {
      // Rating: <div data-testid="icnStarRating" aria-label="bintang 5">
      let rating = 5;
      const ratingEl = item.querySelector('[data-testid="icnStarRating"]');
      if (ratingEl) {
        const aria = ratingEl.getAttribute("aria-label") || "";
        const m = aria.match(/(\d+)/);
        if (m) rating = Math.max(1, Math.min(5, parseInt(m[1], 10)));
      }

      // Date: sibling <p> in the rating row
      let date = "";
      if (ratingEl && ratingEl.parentElement) {
        const dateP = ratingEl.parentElement.querySelector("p");
        if (dateP) date = dateP.textContent.trim();
      }

      // Author: span.name
      const authorEl = item.querySelector("span.name");
      const author = authorEl ? authorEl.textContent.trim() : `Pengulas #${index + 1}`;

      // Variation: [data-testid="lblVarian"]
      const varEl = item.querySelector('[data-testid="lblVarian"]');
      const variation = varEl ? varEl.textContent.trim() : "";

      // Comment: [data-testid="lblItemUlasan"]
      const commentEl = item.querySelector('[data-testid="lblItemUlasan"]');
      const comment = commentEl ? extractTextWithBreaks(commentEl) : "";

      // Review Images: img[data-testid="imgItemPhotoulasan"] (plus data-src fallback)
      const imageSet = new Set();
      item.querySelectorAll('img[data-testid="imgItemPhotoulasan"]').forEach((img) => {
        const url =
          cleanTokopediaImageUrl(img.getAttribute("src")) ||
          cleanTokopediaImageUrl(img.getAttribute("data-src"));
        if (url) imageSet.add(url);
      });
      if (imageSet.size === 0) {
        item.querySelectorAll('img[src*="tokopedia-static.net"]').forEach((img) => {
          const url = cleanTokopediaImageUrl(img.getAttribute("src"));
          if (url) imageSet.add(url);
        });
      }

      const images = Array.from(imageSet);
      const id = `tp_${index + 1}_${author.replace(/[^a-z0-9]/gi, "").slice(0, 12) || "u"}`;

      reviews.push({
        index: index + 1,
        id,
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

  function inferExt(url) {
    try {
      const p = new URL(url).pathname.toLowerCase();
      if (p.endsWith(".webp")) return ".webp";
      if (p.endsWith(".png")) return ".png";
    } catch (_) {}
    return ".jpg";
  }

  function parseAll(doc = document, pageUrl = "") {
    const productName = extractProductName(doc);
    const productDescription = extractProductDescription(doc);
    const reviews = extractReviews(doc);
    const folderName = sanitizeFolderName(productName);

    let totalImages = 0;
    reviews.forEach((r, rIdx) => {
      r.savedImageFiles = [];
      r.images.forEach((url, imgIdx) => {
        const ext = inferExt(url);
        const fn = `review_${String(rIdx + 1).padStart(2, "0")}_img_${String(imgIdx + 1).padStart(2, "0")}${ext}`;
        r.savedImageFiles.push(fn);
        totalImages++;
      });
    });

    return {
      success: true,
      platform: "tokopedia",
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

  const TokopediaParser = {
    sanitizeFolderName,
    extractProductName,
    extractProductDescription,
    extractReviews,
    parseAll,
    parseHtmlString,
  };

  if (typeof window !== "undefined") {
    window.TokopediaParser = TokopediaParser;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = TokopediaParser;
  }
})();

