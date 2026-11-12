// Universal Metadata Extractor Content Script Dispatcher
// Supports Shopee, Tokopedia, and Generic Web pages (read-only DOM extraction)

(() => {
  if (window.__metadataExtractorV2Loaded) return;
  window.__metadataExtractorV2Loaded = true;

  function detectMethod(requestedMethod, url) {
    if (requestedMethod && requestedMethod !== "auto") return requestedMethod;
    if (/shopee\.co\.id/i.test(url)) return "shopee";
    if (/tokopedia\.com/i.test(url)) return "tokopedia";
    return "generic";
  }

  async function ensureReviewsMounted(method) {
    if (method === "shopee") {
      const commentList = document.querySelector(".shopee-product-comment-list, [data-cmtid]");
      if (!commentList) {
        const heading = Array.from(document.querySelectorAll("h2, h3, div")).find((el) =>
          /penilaian produk|ulasan pembeli/i.test(el.textContent || "")
        );
        if (heading) {
          heading.scrollIntoView({ behavior: "smooth", block: "center" });
          await new Promise((r) => setTimeout(r, 700));
        }
      }
    } else if (method === "tokopedia") {
      const feed = document.querySelector("#review-feed article, [data-testid='lblItemUlasan']");
      if (!feed) {
        const heading = Array.from(document.querySelectorAll("h2, h3, p")).find((el) =>
          /ulasan pembeli/i.test(el.textContent || "")
        );
        if (heading) {
          heading.scrollIntoView({ behavior: "smooth", block: "center" });
          await new Promise((r) => setTimeout(r, 700));
        }
      }
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === "extractMetadata" || msg?.type === "scrapeShopee") {
      (async () => {
        try {
          const pageUrl = window.location.href || "";
          const method = detectMethod(
            msg.method || (msg.type === "scrapeShopee" ? "shopee" : "auto"),
            pageUrl
          );
          await ensureReviewsMounted(method);

          let data = null;
          if (method === "shopee") {
            if (!window.ShopeeParser) throw new Error("ShopeeParser belum dimuat.");
            data = window.ShopeeParser.parseAll(document, pageUrl);
            data.platform = "shopee";
          } else if (method === "tokopedia") {
            if (!window.TokopediaParser) throw new Error("TokopediaParser belum dimuat.");
            data = window.TokopediaParser.parseAll(document, pageUrl);
          } else {
            if (!window.GenericParser) throw new Error("GenericParser belum dimuat.");
            data = window.GenericParser.parseAll(document, pageUrl);
          }

          sendResponse({ success: true, method, data });
        } catch (err) {
          sendResponse({
            success: false,
            error: err.message || "Gagal mengekstrak metadata halaman.",
          });
        }
      })();
      return true;
    }
  });
})();
