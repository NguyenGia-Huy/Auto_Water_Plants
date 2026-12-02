(function initAppearance() {
  const STORAGE_KEY = "awp_appearance";

  function normalizeAppearance(input) {
    const theme = input && input.theme === "light" ? "light" : "dark";
    const bgImageUrl = input && typeof input.bgImageUrl === "string" && input.bgImageUrl.startsWith("/")
      ? input.bgImageUrl
      : null;
    const rawOpacity = Number(input && input.bgOpacity);
    const bgOpacity = Number.isFinite(rawOpacity) && rawOpacity >= 15 && rawOpacity <= 90
      ? Math.round(rawOpacity)
      : 62;
    return { theme, bgImageUrl, bgOpacity };
  }

  function applyAppearance(input, options) {
    const opts = options || {};
    const persist = opts.persist !== false;
    const isLoginPage = window.location.pathname === "/login" || window.location.pathname === "/login.html";
    const allowBg = opts.allowBg !== undefined ? opts.allowBg : !isLoginPage;
    const normalized = normalizeAppearance(input);

    const root = document.documentElement;
    root.dataset.theme = normalized.theme;

    const colorSchemeMeta = document.querySelector('meta[name="color-scheme"]');
    if (colorSchemeMeta) {
      colorSchemeMeta.setAttribute("content", normalized.theme);
    }

    if (allowBg && normalized.bgImageUrl) {
      root.classList.add("has-custom-bg");
      root.style.setProperty("--custom-bg-image", `url("${normalized.bgImageUrl}")`);
      root.style.setProperty("--bg-overlay-alpha", String((normalized.bgOpacity / 100).toFixed(2)));
    } else {
      root.classList.remove("has-custom-bg");
      root.style.removeProperty("--custom-bg-image");
      root.style.removeProperty("--bg-overlay-alpha");
    }

    if (persist) {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
      } catch {
        // Ignore storage errors in private browsing
      }
    }

    return normalized;
  }

  window.awpApplyAppearance = applyAppearance;

  try {
    const cached = localStorage.getItem(STORAGE_KEY);
    if (cached) {
      applyAppearance(JSON.parse(cached), { persist: false });
      return;
    }
  } catch {
    // Fallback to default dark theme
  }
  applyAppearance({ theme: "dark", bgImageUrl: null, bgOpacity: 62 }, { persist: false });
})();
