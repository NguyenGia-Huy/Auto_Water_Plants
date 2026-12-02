const currentPage = document.body.dataset.page ?? "overview";
const plantFilter = document.querySelector("#plant-filter");
const connection = document.querySelector("#connection");
const connectionLabel = document.querySelector("#connection-label");
const authUsernameLabel = document.querySelector("#auth-username");
const authControlPill = document.querySelector("#auth-control-pill");
const logoutButton = document.querySelector("#logout-button");
const themeToggleButton = document.querySelector("#theme-toggle");
const settingsLogoutButton = document.querySelector("#settings-logout-button");
const appearanceThemeBadge = document.querySelector("#appearance-theme-badge");
const themeChoiceDark = document.querySelector("#theme-choice-dark");
const themeChoiceLight = document.querySelector("#theme-choice-light");
const bgStatusBadge = document.querySelector("#bg-status-badge");
const bgPreviewBox = document.querySelector("#bg-preview-box");
const bgPreviewLabel = document.querySelector("#bg-preview-label");
const bgFileInput = document.querySelector("#bg-file-input");
const bgUploadBtn = document.querySelector("#bg-upload-btn");
const bgRemoveBtn = document.querySelector("#bg-remove-btn");
const bgOpacityRange = document.querySelector("#bg-opacity-range");
const bgOpacityValue = document.querySelector("#bg-opacity-value");
const appearanceMessage = document.querySelector("#appearance-message");
const usersPanel = document.querySelector("#users-panel");
const usersLockBanner = document.querySelector("#users-lock-banner");
const usersCountBadge = document.querySelector("#users-count");
const usersList = document.querySelector("#users-list");
const usersMessage = document.querySelector("#users-message");
const addUserForm = document.querySelector("#add-user-form");
const newUsernameInput = document.querySelector("#new-username");
const newEmailInput = document.querySelector("#new-email");
const newPasswordInput = document.querySelector("#new-password");
const newRoleSelect = document.querySelector("#new-role");
const addUserSubmit = document.querySelector("#add-user-submit");
const securityStatusPill = document.querySelector("#security-status-pill");
const selfEmailBadge = document.querySelector("#self-email-badge");
const selfTotpBadge = document.querySelector("#self-totp-badge");
const selfEmailForm = document.querySelector("#self-email-form");
const selfEmailInput = document.querySelector("#self-email-input");
const selfEmailSave = document.querySelector("#self-email-save");
const totpSetupBtn = document.querySelector("#totp-setup-btn");
const totpDisableBtn = document.querySelector("#totp-disable-btn");
const totpSetupBox = document.querySelector("#totp-setup-box");
const totpQrWrap = document.querySelector("#totp-qr-wrap");
const totpSecretCode = document.querySelector("#totp-secret-code");
const totpCopySecretBtn = document.querySelector("#totp-copy-secret");
const totpConfirmForm = document.querySelector("#totp-confirm-form");
const totpConfirmCodeInput = document.querySelector("#totp-confirm-code");
const totpConfirmBtn = document.querySelector("#totp-confirm-btn");
const securityMessage = document.querySelector("#security-message");
const dbDateSelect = document.querySelector("#db-date-select");
const dbLimitSelect = document.querySelector("#db-limit-select");
const dbDailySummaryBody = document.querySelector("#db-daily-summary-body");
const dbTelemetryBody = document.querySelector("#db-telemetry-body");
const dbPruneBtn = document.querySelector("#db-prune-btn");
const dbPruneMessage = document.querySelector("#db-prune-message");
const alertTypeFilter = document.querySelector("#alert-type-filter");
const alertDateFilter = document.querySelector("#alert-date-filter");
const soilAlertsList = document.querySelector("#soil-alerts-list");
const controlMessage = document.querySelector("#control-message");
const chartTooltip = document.querySelector("#chart-tooltip");
const csvBadge = document.querySelector("#csv-badge");
const csvMeta = document.querySelector("#csv-meta");
const csvMessage = document.querySelector("#csv-message");
const csvEnabledSelect = document.querySelector("#csv-enabled");
const csvIntervalInput = document.querySelector("#csv-interval");
const csvPlantSelect = document.querySelector("#csv-plant-id");
const csvStartTimeInput = document.querySelector("#csv-start-time");
const csvEndTimeInput = document.querySelector("#csv-end-time");
const csvDownloadDbLink = document.querySelector("#csv-download-db");
const presetChips = Array.from(document.querySelectorAll(".preset-chip"));
const svgNamespace = "http://www.w3.org/2000/svg";

let deviceOnline = false;
let modeChangePending = false;
let thresholdsChangePending = false;
let csvFormDirty = false;
let refreshInFlight = false;
let refreshTimerId = null;
let redirectingToLogin = false;
let currentAuthUser = null;
let currentAppearance = { theme: "dark", bgImageUrl: null, bgOpacity: 62 };

function setAppearanceMessage(text, isError = false) {
  if (!appearanceMessage) return;
  appearanceMessage.textContent = text;
  appearanceMessage.classList.toggle("is-error", isError);
}

function renderAppearanceControls(appearance) {
  if (!appearance) return;
  currentAppearance = {
    theme: appearance.theme === "light" ? "light" : "dark",
    bgImageUrl: appearance.bgImageUrl ?? null,
    bgOpacity: Number.isFinite(Number(appearance.bgOpacity)) ? Number(appearance.bgOpacity) : 62,
  };
  if (typeof window.awpApplyAppearance === "function") {
    window.awpApplyAppearance(currentAppearance, { persist: true });
  }
  const isLight = currentAppearance.theme === "light";
  if (themeToggleButton) {
    themeToggleButton.textContent = isLight ? "Chế độ Tối" : "Chế độ Sáng";
    themeToggleButton.setAttribute("aria-pressed", String(isLight));
  }
  if (appearanceThemeBadge) {
    appearanceThemeBadge.textContent = isLight ? "Chế độ Sáng" : "Chế độ Tối";
  }
  themeChoiceDark?.classList.toggle("is-selected", !isLight);
  themeChoiceLight?.classList.toggle("is-selected", isLight);

  const hasBg = Boolean(currentAppearance.bgImageUrl);
  if (bgStatusBadge) {
    bgStatusBadge.textContent = hasBg ? "Đang dùng ảnh nền" : "Nền mặc định";
    bgStatusBadge.classList.toggle("is-active-badge", hasBg);
  }
  if (bgPreviewBox) {
    bgPreviewBox.classList.toggle("has-image", hasBg);
    bgPreviewBox.style.backgroundImage = hasBg ? `url("${currentAppearance.bgImageUrl}")` : "";
  }
  if (bgPreviewLabel) {
    bgPreviewLabel.textContent = hasBg
      ? "Ảnh nền đang áp dụng cho toàn bộ web"
      : "Chưa cài ảnh nền — đang dùng nền mặc định";
  }
  if (bgRemoveBtn) {
    bgRemoveBtn.hidden = !hasBg;
  }
  if (bgOpacityRange && document.activeElement !== bgOpacityRange) {
    bgOpacityRange.value = String(currentAppearance.bgOpacity);
  }
  if (bgOpacityValue) {
    bgOpacityValue.textContent = `${currentAppearance.bgOpacity}%`;
  }
}

async function saveAppearancePatch(patch, successMessage = null) {
  const result = await requestUserApi("/api/auth/appearance", {
    method: "PATCH",
    body: patch,
  });
  renderAppearanceControls(result.appearance);
  if (successMessage) {
    setAppearanceMessage(successMessage);
  }
  return result.appearance;
}

const PLANT_STORAGE_KEY = "awp_selected_plant";
if (plantFilter) {
  const savedPlant = sessionStorage.getItem(PLANT_STORAGE_KEY);
  if (savedPlant !== null && Array.from(plantFilter.options).some((opt) => opt.value === savedPlant)) {
    plantFilter.value = savedPlant;
  }
}

function setText(selector, value) {
  const el = document.querySelector(selector);
  if (el) el.textContent = value;
}

function redirectToLogin() {
  if (redirectingToLogin) return;
  redirectingToLogin = true;
  if (refreshTimerId !== null) {
    window.clearTimeout(refreshTimerId);
    refreshTimerId = null;
  }
  window.location.replace("/login");
}

function selectedPlantId() {
  return plantFilter ? plantFilter.value : "1";
}

function queryString() {
  const params = new URLSearchParams();
  const plantId = selectedPlantId();
  if (plantId) params.set("plantId", plantId);
  return params.toString();
}

async function fetchJson(url, timeoutMs = 5000) {
  const response = await fetch(url, {
    cache: "no-store",
    credentials: "same-origin",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (response.status === 401) {
    redirectToLogin();
    throw new Error("Phiên đăng nhập đã hết hạn.");
  }
  if (!response.ok) throw new Error(`Request failed (${response.status})`);
  return response.json();
}

function formatTime(value) {
  if (!value) return "Chưa có dữ liệu";
  return new Date(value).toLocaleString("vi-VN");
}

function formatSoilStatus(status) {
  switch (status) {
    case "dry": return "Khô — Cần tưới";
    case "moist": return "Đang trong ngưỡng — Giữ trạng thái";
    case "wet": return "Đủ ẩm — Tắt bơm";
    case "error": return "Lỗi cảm biến";
    default: return "--";
  }
}

function formatAutoDecision(decision) {
  if (!decision) return "Web kiểm tra DB: chưa có quyết định";
  const soilText = decision.soil !== null && decision.soil !== undefined ? `${decision.soil}%` : "--";
  switch (decision.reason) {
    case "soil_dry":
      return decision.shouldSend
        ? `DB: đất khô (${soilText}) → đã gửi lệnh BẬT bơm`
        : `DB: đất khô (${soilText}) → bơm đang BẬT`;
    case "soil_wet":
      return decision.shouldSend
        ? `DB: đất đủ ẩm (${soilText}) → đã gửi lệnh TẮT bơm`
        : `DB: đất đủ ẩm (${soilText}) → bơm đang TẮT`;
    case "soil_moist_hold":
      return `DB: đất ẩm vừa (${soilText}) → giữ nguyên bơm`;
    case "soil_sensor_error":
      return "DB: lỗi cảm biến đất → giữ bơm TẮT";
    case "manual_mode":
      return "Đang ở chế độ Thủ công (tắt tự động)";
    case "device_offline":
      return "ESP32 offline — tạm dừng gửi lệnh tự động";
    case "peripherals_not_ready":
      return "Linh kiện ESP32 chưa sẵn sàng";
    case "no_water":
      return "Hết nước — tạm dừng bật bơm tự động";
    case "pump_timeout_locked":
      return "Bơm đang bị khóa quá thời gian (cần Mở khóa bơm)";
    default:
      return "Web kiểm tra DB: chờ dữ liệu";
  }
}

function formatReason(reason) {
  if (typeof reason === "string" && reason.startsWith("manual_user:")) {
    return `Người dùng ${reason.slice("manual_user:".length)} bấm trên Web`;
  }
  switch (reason) {
    case "soil_dry": return "Đất khô (< ngưỡng bật)";
    case "soil_wet": return "Đất đủ ẩm (>= ngưỡng tắt)";
    case "soil_sensor_error": return "Lỗi cảm biến đất";
    case "manual_user": return "Người dùng bấm trên Web";
    default: return reason ?? "";
  }
}

function renderControlHistory(events) {
  const list = document.querySelector("#control-history");
  if (!list) return;
  list.replaceChildren();
  if (!events || events.length === 0) {
    const empty = document.createElement("li");
    empty.className = "event-empty";
    empty.textContent = "Chưa có lệnh điều khiển nào được gửi từ Web.";
    list.append(empty);
    return;
  }
  for (const event of events) {
    const isAuto = event.source === "web-auto";
    const item = document.createElement("li");
    item.className = isAuto ? "event-item" : "event-item is-manual";

    const left = document.createElement("div");
    const titleRow = document.createElement("div");
    titleRow.className = "event-title-row";

    const badge = document.createElement("span");
    badge.className = "event-badge";
    badge.textContent = isAuto ? "Tự động" : "Thủ công";

    const cmd = document.createElement("span");
    cmd.className = "event-cmd";
    cmd.textContent = `${event.command}=${event.payload}`;

    titleRow.append(badge, cmd);

    const detail = document.createElement("div");
    detail.className = "hint";
    const soilPart = event.soil !== null && event.soil !== undefined ? `Đất ${event.soil}% · ` : "";
    detail.textContent = `${soilPart}${formatReason(event.reason)}`;
    left.append(titleRow, detail);

    const right = document.createElement("div");
    right.className = "event-meta";
    right.textContent = `Chậu ${event.plant_id} · ${formatTime(event.created_at)}`;

    item.append(left, right);
    list.append(item);
  }
}

function setState(element, value, positiveLabel, negativeLabel) {
  if (!element) return;
  element.textContent = value === null ? "--" : value ? positiveLabel : negativeLabel;
  element.classList.toggle("is-on", value === true);
  element.classList.toggle("is-off", value === false);
}

function setComponentState(element, value, labels = ["OK", "Lỗi"]) {
  if (!element) return;
  element.textContent = value === null ? "--" : value ? labels[0] : labels[1];
  element.classList.toggle("is-on", value === true);
  element.classList.toggle("is-off", value === false);
}

function updateControlAvailability(data) {
  const sendMode = document.querySelector("#send-mode");
  if (!sendMode) return;
  const canSend = Boolean(selectedPlantId()) && deviceOnline;
  sendMode.disabled = !canSend;
  const sendThreshold = document.querySelector("#send-threshold");
  if (sendThreshold) sendThreshold.disabled = !canSend;
  const pumpOn = document.querySelector("#pump-on");
  if (pumpOn) pumpOn.disabled = !canSend || data?.mode !== "manual";
  const pumpOff = document.querySelector("#pump-off");
  if (pumpOff) pumpOff.disabled = !canSend || data?.mode !== "manual";
  const pumpReset = document.querySelector("#pump-reset");
  if (pumpReset) pumpReset.disabled = !canSend;
}

function updateLatest(data, status = null) {
  const soilMeter = document.querySelector("#soil-meter");
  const soilState = document.querySelector("#soil-health");
  const pumpDriverState = document.querySelector("#pump-driver-state");
  const oledState = document.querySelector("#oled-state");
  const dhtState = document.querySelector("#dht-state");
  const waterState = document.querySelector("#water-state");

  if (status && document.querySelector("#diag-mqtt-topic")) {
    setText("#diag-mqtt-topic", status.topic ?? "--");
  }

  if (!data) {
    setText("#soil-value", "--");
    if (soilMeter) soilMeter.style.width = "0%";
    setText("#soil-status", "Trạng thái đất (DB): --");
    setState(document.querySelector("#pump-state"), null, "ĐANG CHẠY", "ĐANG TẮT");
    setComponentState(soilState, null);
    setComponentState(pumpDriverState, null);
    setComponentState(oledState, null);
    setText("#soil-time", "Chưa có dữ liệu");
    setText("#pump-mode", "Chế độ: --");
    setText("#alerts", "Cảnh báo hệ thống: --");
    setText("#diag-soil-pct", "--");
    setText("#diag-soil-raw", "--");
    setText("#diag-soil-status", "--");
    setText("#diag-mode-pump", "--");
    setText("#diag-thresholds", "--");
    setText("#diag-env", "--");
    updateControlAvailability(null);
    return;
  }

  setText("#soil-value", data.soil ?? "--");
  if (soilMeter) {
    soilMeter.style.width = `${Math.max(0, Math.min(100, data.soil ?? 0))}%`;
  }
  setText("#soil-status", `Trạng thái đất (DB): ${formatSoilStatus(data.soil_status)}`);
  setText("#soil-time", `Cập nhật: ${formatTime(data.received_at)}`);
  setState(document.querySelector("#pump-state"), data.pump_on, "ĐANG CHẠY", "ĐANG TẮT");

  const modeText = data.mode === "auto"
    ? "Tự động (Web đọc DB)"
    : data.mode === "manual"
      ? "Thủ công"
      : (data.mode ?? "--");
  setText("#pump-mode", `Chế độ: ${modeText}`);
  setText("#alerts", `Cảnh báo hệ thống: ${data.alerts ?? "--"}`);

  if (soilState) {
    if (data.soil_init_ok === false) setComponentState(soilState, false, ["OK", "Khởi tạo lỗi"]);
    else if (data.soil_ok === null) setComponentState(soilState, null);
    else if (data.soil_real === false) setComponentState(soilState, true, ["Mô phỏng", "Lỗi"]);
    else setComponentState(soilState, data.soil_ok);
  }
  setComponentState(pumpDriverState, data.pump_gpio_ok);
  setComponentState(oledState, data.oled_ok);
  if (dhtState && data.dht_ok !== null) {
    setComponentState(dhtState, data.dht_ok);
  }
  if (waterState && data.water_ok !== null) {
    setComponentState(waterState, data.water_ok, ["Đủ nước", "Hết nước"]);
  }

  // Overview quick-link health summary
  const healthSummary = document.querySelector("#overview-health-summary");
  if (healthSummary) {
    const allReady = data.soil_init_ok === true && data.pump_gpio_ok === true && data.oled_ok === true;
    healthSummary.textContent = allReady
      ? `Soil ADC, L298N, OLED đều OK · Cảnh báo: ${data.alerts ?? 0}`
      : `Có linh kiện cần kiểm tra · Cảnh báo: ${data.alerts ?? "--"}`;
  }

  // Diagnostics page detailed fields
  setText("#diag-soil-pct", data.soil !== null && data.soil !== undefined ? `${data.soil}%` : "--");
  setText("#diag-soil-raw", data.soil_raw !== null && data.soil_raw !== undefined ? String(data.soil_raw) : "--");
  setText("#diag-soil-status", formatSoilStatus(data.soil_status));
  const pumpShort = data.pump_on === null ? "--" : data.pump_on ? "Bơm BẬT" : "Bơm TẮT";
  setText("#diag-mode-pump", `${modeText} · ${pumpShort}`);
  const thresholdsText = data.low_threshold !== null && data.high_threshold !== null
    ? `Bật < ${data.low_threshold}% · Tắt >= ${data.high_threshold}%`
    : "--";
  setText("#diag-thresholds", thresholdsText);
  const envParts = [];
  if (data.temp !== null && data.temp !== undefined) envParts.push(`${data.temp}°C`);
  if (data.humidity !== null && data.humidity !== undefined) envParts.push(`${data.humidity}% RH`);
  setText("#diag-env", envParts.length > 0 ? envParts.join(" · ") : "Chưa tích hợp DHT22");

  const modeSelect = document.querySelector("#mode-select");
  if (modeSelect) {
    if (modeChangePending && data.mode === modeSelect.value) modeChangePending = false;
    if (!modeChangePending && document.activeElement !== modeSelect && data.mode) {
      modeSelect.value = data.mode;
    }
  }
  const lowInput = document.querySelector("#low-threshold");
  const highInput = document.querySelector("#high-threshold");
  if (lowInput && highInput) {
    if (thresholdsChangePending
        && Number(lowInput.value) === data.low_threshold
        && Number(highInput.value) === data.high_threshold) {
      thresholdsChangePending = false;
    }
    for (const [input, value] of [
      [lowInput, data.low_threshold],
      [highInput, data.high_threshold],
    ]) {
      if (!thresholdsChangePending && document.activeElement !== input && value !== null) {
        input.value = value;
      }
    }
  }
  updateControlAvailability(data);
}

async function sendCommand(command, value) {
  const plantId = selectedPlantId();
  if (!plantId) {
    throw new Error("Hãy chọn một chậu cụ thể trước khi gửi lệnh.");
  }

  const response = await fetch("/api/commands", {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ plantId, command, value }),
    signal: AbortSignal.timeout(8000),
  });
  if (response.status === 401) {
    redirectToLogin();
    throw new Error("Phiên đăng nhập đã hết hạn.");
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? `Lỗi gửi lệnh (${response.status})`);
  if (controlMessage) {
    controlMessage.textContent = `${result.message} (${result.topic})`;
    controlMessage.classList.remove("is-error");
  }
}

function bindCommandButton(id, command, readValue) {
  const button = document.querySelector(id);
  if (!button) return;
  button.addEventListener("click", async () => {
    if (controlMessage) {
      controlMessage.textContent = "Đang gửi lệnh...";
      controlMessage.classList.remove("is-error");
    }
    try {
      await sendCommand(command, readValue());
    } catch (error) {
      if (command === "mode") modeChangePending = false;
      if (command === "threshold") thresholdsChangePending = false;
      if (controlMessage) {
        controlMessage.textContent = error.message;
        controlMessage.classList.add("is-error");
      }
    }
  });
}

function svgElement(name, attributes = {}) {
  const element = document.createElementNS(svgNamespace, name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  return element;
}

function formatShortClock(value) {
  if (!value) return "";
  return new Date(value).toLocaleTimeString("vi-VN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function updateChartStats(samples) {
  if (!document.querySelector("#stat-soil-min")) return;
  if (!samples || samples.length === 0) {
    setText("#stat-soil-min", "--");
    setText("#stat-soil-avg", "--");
    setText("#stat-soil-max", "--");
    return;
  }
  const values = samples.map((row) => row.soil);
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const avgVal = values.reduce((acc, v) => acc + v, 0) / values.length;
  setText("#stat-soil-min", `${minVal.toFixed(1)}%`);
  setText("#stat-soil-avg", `${avgVal.toFixed(1)}%`);
  setText("#stat-soil-max", `${maxVal.toFixed(1)}%`);
}

function drawChart(rows, latest = null) {
  const chart = document.querySelector("#soil-chart");
  if (!chart) return;
  const emptyMessage = document.querySelector("#chart-empty");
  chart.replaceChildren();
  if (chartTooltip) chartTooltip.hidden = true;

  const samples = rows.filter((row) => Number.isFinite(row.soil));
  setText("#sample-count", `${samples.length} mẫu gần nhất`);
  updateChartStats(samples);

  if (samples.length === 0) {
    if (emptyMessage) emptyMessage.hidden = false;
    return;
  }
  if (emptyMessage) emptyMessage.hidden = true;

  const leftPad = 46;
  const rightX = 706;
  const topY = 24;
  const bottomY = 214;
  const plotWidth = rightX - leftPad;
  const plotHeight = bottomY - topY;
  const yForValue = (v) => bottomY - (Math.max(0, Math.min(100, v)) / 100) * plotHeight;

  const defs = svgElement("defs");
  const gradient = svgElement("linearGradient", { id: "soil-area-gradient", x1: "0", y1: "0", x2: "0", y2: "1" });
  gradient.append(
    svgElement("stop", { offset: "0%", "stop-color": "#0ea5e9", "stop-opacity": "0.34" }),
    svgElement("stop", { offset: "55%", "stop-color": "#10b981", "stop-opacity": "0.14" }),
    svgElement("stop", { offset: "100%", "stop-color": "#10b981", "stop-opacity": "0.01" })
  );
  defs.append(gradient);
  chart.append(defs);

  for (const value of [0, 25, 50, 75, 100]) {
    const y = yForValue(value);
    chart.append(svgElement("line", { x1: leftPad, y1: y, x2: rightX, y2: y, class: "grid-line" }));
    const label = svgElement("text", { x: 4, y: y + 4, class: "axis-label" });
    label.textContent = `${value}%`;
    chart.append(label);
  }

  const refSource = latest ?? samples[samples.length - 1];
  if (Number.isFinite(refSource?.low_threshold)) {
    const lowY = yForValue(refSource.low_threshold);
    chart.append(svgElement("line", { x1: leftPad, y1: lowY, x2: rightX, y2: lowY, class: "threshold-line-low" }));
    const lowTag = svgElement("text", { x: rightX - 4, y: Math.max(topY + 10, lowY - 5), "text-anchor": "end", class: "threshold-tag threshold-tag-low" });
    lowTag.textContent = `Bật ${refSource.low_threshold}%`;
    chart.append(lowTag);
  }
  if (Number.isFinite(refSource?.high_threshold)) {
    const highY = yForValue(refSource.high_threshold);
    chart.append(svgElement("line", { x1: leftPad, y1: highY, x2: rightX, y2: highY, class: "threshold-line-high" }));
    const highTag = svgElement("text", { x: rightX - 4, y: Math.max(topY + 10, highY - 5), "text-anchor": "end", class: "threshold-tag threshold-tag-high" });
    highTag.textContent = `Tắt ${refSource.high_threshold}%`;
    chart.append(highTag);
  }

  const coords = samples.map((row, index) => ({
    row,
    x: samples.length === 1 ? leftPad + plotWidth / 2 : leftPad + index * (plotWidth / (samples.length - 1)),
    y: yForValue(row.soil),
  }));

  if (coords.length > 1) {
    const first = coords[0];
    const last = coords[coords.length - 1];
    const areaPoints = [
      `${first.x},${bottomY}`,
      ...coords.map((p) => `${p.x},${p.y}`),
      `${last.x},${bottomY}`,
    ].join(" ");
    chart.append(svgElement("polygon", { points: areaPoints, class: "soil-area" }));
  }

  const linePoints = coords.map((p) => `${p.x},${p.y}`).join(" ");
  chart.append(svgElement("polyline", { points: linePoints, class: "soil-line" }));

  const xLabelIndices = coords.length === 1
    ? [0]
    : coords.length === 2
      ? [0, 1]
      : [0, Math.floor((coords.length - 1) / 2), coords.length - 1];
  for (const idx of xLabelIndices) {
    const p = coords[idx];
    const anchor = idx === 0 ? "start" : idx === coords.length - 1 ? "end" : "middle";
    const xLabel = svgElement("text", { x: p.x, y: 242, "text-anchor": anchor, class: "axis-label" });
    xLabel.textContent = formatShortClock(p.row.received_at);
    chart.append(xLabel);
  }

  coords.forEach(({ row, x, y }) => {
    const point = svgElement("circle", { cx: x, cy: y, r: coords.length > 50 ? 2.6 : 3.6, class: "soil-point" });
    const showTooltip = () => {
      if (!chartTooltip) return;
      const pumpText = row.pump_on === null ? "--" : row.pump_on ? "Đang bật" : "Đang tắt";
      const rawText = row.soil_raw !== null && row.soil_raw !== undefined ? ` · Raw ${row.soil_raw}` : "";
      chartTooltip.replaceChildren();
      const strong = document.createElement("strong");
      strong.textContent = `Độ ẩm: ${row.soil}%`;
      const meta1 = document.createElement("div");
      meta1.textContent = `Bơm: ${pumpText}${rawText}`;
      const meta2 = document.createElement("div");
      meta2.textContent = formatTime(row.received_at);
      chartTooltip.append(strong, meta1, meta2);
      chartTooltip.style.left = `${(x / 720) * 100}%`;
      chartTooltip.style.top = `${(y / 260) * 100}%`;
      chartTooltip.hidden = false;
    };
    const hideTooltip = () => {
      if (chartTooltip) chartTooltip.hidden = true;
    };
    point.addEventListener("mouseenter", showTooltip);
    point.addEventListener("focus", showTooltip);
    point.addEventListener("mouseleave", hideTooltip);
    point.addEventListener("blur", hideTooltip);
    chart.append(point);
  });
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${bytes ?? 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function updateCsvDownloadLinks() {
  if (!csvDownloadDbLink) return;
  const plantId = selectedPlantId();
  if (plantId) {
    csvDownloadDbLink.href = `/api/csv/download?source=db&plantId=${encodeURIComponent(plantId)}`;
    csvDownloadDbLink.download = `plant-${plantId}-db.csv`;
  } else {
    csvDownloadDbLink.href = "/api/csv/download?source=db";
    csvDownloadDbLink.download = "plant-data-db.csv";
  }
}

function syncPresetChips() {
  if (!csvIntervalInput || presetChips.length === 0) return;
  const currentVal = String(csvIntervalInput.value ?? "").trim();
  for (const chip of presetChips) {
    chip.classList.toggle("is-active", chip.dataset.csvInterval === currentVal);
  }
}

function renderCsvStatus(csvStatus) {
  if (!csvStatus || !csvBadge) return;

  const isRecordingNow = csvStatus.enabled && csvStatus.inScheduleWindow;
  const isWaitingSchedule = csvStatus.enabled && !csvStatus.inScheduleWindow;
  csvBadge.classList.toggle("is-recording", isRecordingNow);
  csvBadge.classList.toggle("is-waiting", isWaitingSchedule);
  if (isRecordingNow) {
    csvBadge.textContent = csvStatus.intervalSeconds === 0
      ? "Đang ghi mọi bản tin"
      : `Đang ghi mỗi ${csvStatus.intervalSeconds}s`;
  } else if (isWaitingSchedule) {
    csvBadge.textContent = "Đang bật (chờ khung giờ)";
  } else {
    csvBadge.textContent = "Đang tắt ghi tự động";
  }

  if (csvMeta) {
    const lastPart = csvStatus.lastSavedAt
      ? `Lần lưu cuối: ${formatTime(csvStatus.lastSavedAt)}`
      : "Chưa lưu dòng nào";
    csvMeta.textContent = `Đã lưu ${csvStatus.rowCount} dòng (${formatBytes(csvStatus.fileSizeBytes)}) · ${lastPart} · File: ${csvStatus.filePath}`;
  }

  if (!csvFormDirty && csvEnabledSelect && csvIntervalInput && csvPlantSelect && csvStartTimeInput && csvEndTimeInput) {
    const csvInputs = [csvEnabledSelect, csvIntervalInput, csvPlantSelect, csvStartTimeInput, csvEndTimeInput];
    if (!csvInputs.includes(document.activeElement)) {
      csvEnabledSelect.value = String(Boolean(csvStatus.enabled));
      csvIntervalInput.value = String(csvStatus.intervalSeconds ?? 10);
      csvPlantSelect.value = csvStatus.plantId ?? "";
      csvStartTimeInput.value = csvStatus.startTime ?? "";
      csvEndTimeInput.value = csvStatus.endTime ?? "";
      syncPresetChips();
    }
  }
}

async function postCsvAction(url, body = {}) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  if (response.status === 401) {
    redirectToLogin();
    throw new Error("Phiên đăng nhập đã hết hạn.");
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? `Lỗi thao tác CSV (${response.status})`);
  return result;
}

function updateConnectionBanner(status) {
  if (connection) connection.classList.toggle("connected", Boolean(status.mqttConnected));
  if (connectionLabel) {
    connectionLabel.textContent = status.mqttConnected ? "MQTT đã kết nối" : "Đang chờ MQTT";
  }
  deviceOnline = Boolean(status.mqttConnected) && status.deviceStatus === "online";
  const deviceState = document.querySelector("#device-state");
  setState(deviceState, status.deviceStatus === null ? null : deviceOnline, "ONLINE", "OFFLINE");
  setText(
    "#device-time",
    status.deviceStatus === null
      ? "Chưa nhận trạng thái từ ESP32"
      : `Trạng thái MQTT: ${status.deviceStatus}`
  );
  setText("#auto-decision", formatAutoDecision(status.autoDecision));
}

function syncDateOptions(selectEl, dates) {
  if (!selectEl) return;
  const previousValue = selectEl.value;
  const currentOptions = Array.from(selectEl.options).map((o) => o.value);
  const desiredOptions = ["", ...dates];
  if (
    currentOptions.length === desiredOptions.length
    && currentOptions.every((val, idx) => val === desiredOptions[idx])
  ) {
    return;
  }
  selectEl.replaceChildren();
  const allOpt = document.createElement("option");
  allOpt.value = "";
  allOpt.textContent = "Tất cả (30 ngày)";
  selectEl.append(allOpt);
  for (const date of dates) {
    const opt = document.createElement("option");
    opt.value = date;
    opt.textContent = date;
    selectEl.append(opt);
  }
  if (desiredOptions.includes(previousValue)) {
    selectEl.value = previousValue;
  }
}

function renderDatabaseTelemetry(data) {
  if (!data) return;
  setText("#db-total-rows", String(data.totalRows ?? 0));
  setText("#db-retention-days", `${data.retentionDays ?? 30} ngày`);
  setText("#db-retention-note", `Tự động xóa dữ liệu vượt quá ${data.retentionDays ?? 30} ngày`);
  setText("#db-days-summary", `${data.daysCount ?? 0} ngày đang lưu trong plant-data.sqlite`);
  setText("#db-daily-badge", `${data.daysCount ?? 0} ngày`);

  const dates = (data.dailySummary ?? []).map((item) => item.date).filter(Boolean);
  syncDateOptions(dbDateSelect, dates);

  if (dbDailySummaryBody) {
    dbDailySummaryBody.replaceChildren();
    if (!data.dailySummary || data.dailySummary.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 7;
      td.className = "table-empty";
      td.textContent = "Chưa có dữ liệu độ ẩm đất trong 30 ngày gần nhất.";
      tr.append(td);
      dbDailySummaryBody.append(tr);
    } else {
      for (const day of data.dailySummary) {
        const tr = document.createElement("tr");
        tr.className = dbDateSelect?.value === day.date ? "is-selected-row" : "is-clickable-row";
        tr.title = `Bấm để lọc chi tiết ngày ${day.date}`;
        tr.addEventListener("click", () => {
          if (dbDateSelect) {
            dbDateSelect.value = dbDateSelect.value === day.date ? "" : day.date;
            refreshDashboard();
          }
        });
        const cells = [
          day.date,
          String(day.sampleCount),
          day.minSoil !== null ? `${day.minSoil}%` : "--",
          day.avgSoil !== null ? `${day.avgSoil}%` : "--",
          day.maxSoil !== null ? `${day.maxSoil}%` : "--",
          String(day.pumpOnCount),
          formatTime(day.lastAt),
        ];
        for (const text of cells) {
          const td = document.createElement("td");
          td.textContent = text;
          tr.append(td);
        }
        dbDailySummaryBody.append(tr);
      }
    }
  }

  if (dbTelemetryBody) {
    dbTelemetryBody.replaceChildren();
    if (!data.rows || data.rows.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 9;
      td.className = "table-empty";
      td.textContent = "Không có bản ghi độ ẩm đất nào phù hợp bộ lọc.";
      tr.append(td);
      dbTelemetryBody.append(tr);
    } else {
      for (const row of data.rows) {
        const tr = document.createElement("tr");
        const isOver = Number.isFinite(row.soil) && Number.isFinite(row.high_threshold) && row.soil > row.high_threshold;
        const isDry = row.soil_status === "dry";
        if (isOver) tr.className = "row-overwatered";
        else if (isDry) tr.className = "row-dry";

        const thresholdText = row.low_threshold !== null && row.high_threshold !== null
          ? `${row.low_threshold}% / ${row.high_threshold}%`
          : "--";
        const pumpText = row.pump_on === null ? "--" : row.pump_on ? "BẬT" : "TẮT";
        const statusText = isOver
          ? "Vượt ngưỡng (Úng)"
          : formatSoilStatus(row.soil_status);
        const cells = [
          row.recorded_date ?? "--",
          formatShortClock(row.received_at),
          `Chậu ${row.plant_id}`,
          row.soil !== null && row.soil !== undefined ? `${row.soil}%` : "--",
          row.soil_raw !== null && row.soil_raw !== undefined ? String(row.soil_raw) : "--",
          statusText,
          thresholdText,
          pumpText,
          row.mode === "auto" ? "Tự động" : row.mode === "manual" ? "Thủ công" : (row.mode ?? "--"),
        ];
        for (const text of cells) {
          const td = document.createElement("td");
          td.textContent = text;
          tr.append(td);
        }
        dbTelemetryBody.append(tr);
      }
    }
  }
}

function renderSoilAlerts(data) {
  if (!data) return;
  const summary = data.summary ?? {};
  setText("#alert-dry-count", String(summary.dryCount ?? 0));
  setText("#alert-overwater-count", String(summary.overwateredCount ?? 0));

  const alertDates = (summary.dailyCounts ?? []).map((item) => item.date).filter(Boolean);
  syncDateOptions(alertDateFilter, alertDates);

  if (!soilAlertsList) return;
  soilAlertsList.replaceChildren();
  const alerts = data.alerts ?? [];
  if (alerts.length === 0) {
    const empty = document.createElement("li");
    empty.className = "event-empty";
    empty.textContent = "Chưa có cảnh báo đất khô hay vượt ngưỡng gây úng nào trong bộ lọc hiện tại.";
    soilAlertsList.append(empty);
    return;
  }

  for (const alert of alerts) {
    const isOverwatered = alert.alertType === "overwatered";
    const item = document.createElement("li");
    item.className = isOverwatered ? "alert-db-item is-overwatered" : "alert-db-item is-dry";

    const left = document.createElement("div");
    const titleRow = document.createElement("div");
    titleRow.className = "event-title-row";

    const badge = document.createElement("span");
    badge.className = isOverwatered ? "alert-type-badge is-overwatered" : "alert-type-badge is-dry";
    badge.textContent = isOverwatered ? "Vượt ngưỡng gây úng" : "Đất khô";

    const metric = document.createElement("span");
    metric.className = "event-cmd";
    const pumpState = alert.pumpOn ? " · Bơm đang BẬT" : " · Bơm TẮT";
    metric.textContent = `Độ ẩm ${alert.soil}%${pumpState}`;

    titleRow.append(badge, metric);

    if (alert.severity === "critical") {
      const sev = document.createElement("span");
      sev.className = "alert-severity-tag";
      sev.textContent = "Mức nghiêm trọng";
      titleRow.append(sev);
    }

    const detail = document.createElement("div");
    detail.className = "hint";
    detail.textContent = alert.message;
    left.append(titleRow, detail);

    const right = document.createElement("div");
    right.className = "event-meta";
    right.textContent = `Chậu ${alert.plantId} · ${alert.recordedDate} · ${formatShortClock(alert.createdAt)}`;

    item.append(left, right);
    soilAlertsList.append(item);
  }
}

async function refreshDashboard() {
  if (refreshInFlight) return;
  refreshInFlight = true;
  if (refreshTimerId !== null) {
    window.clearTimeout(refreshTimerId);
    refreshTimerId = null;
  }
  try {
    const query = queryString();
    const suffix = query ? `?${query}` : "";
    const plantId = selectedPlantId();
    const statusQuery = plantId ? `?plantId=${encodeURIComponent(plantId)}` : "";

    if (currentPage === "settings") {
      const status = await fetchJson(`/api/status${statusQuery}`);
      updateConnectionBanner(status);
    } else if (currentPage === "database") {
      const dbParams = new URLSearchParams();
      if (plantId) dbParams.set("plantId", plantId);
      if (dbDateSelect?.value) dbParams.set("date", dbDateSelect.value);
      dbParams.set("limit", dbLimitSelect?.value || "100");

      const alertParams = new URLSearchParams();
      if (plantId) alertParams.set("plantId", plantId);
      if (alertDateFilter?.value) alertParams.set("date", alertDateFilter.value);
      if (alertTypeFilter?.value) alertParams.set("type", alertTypeFilter.value);
      alertParams.set("limit", "150");

      const [status, dbData, alertsData] = await Promise.all([
        fetchJson(`/api/status${statusQuery}`),
        fetchJson(`/api/database/telemetry?${dbParams.toString()}`),
        fetchJson(`/api/database/alerts?${alertParams.toString()}`),
      ]);
      updateConnectionBanner(status);
      renderDatabaseTelemetry(dbData);
      renderSoilAlerts(alertsData);
    } else if (currentPage === "charts") {
      const [status, latest, history, csvStatus] = await Promise.all([
        fetchJson(`/api/status${statusQuery}`),
        fetchJson(`/api/telemetry/latest${suffix}`),
        fetchJson(`/api/telemetry/history?limit=100${query ? `&${query}` : ""}`),
        fetchJson("/api/csv/status"),
      ]);
      updateConnectionBanner(status);
      updateLatest(latest, status);
      drawChart(history, latest);
      renderCsvStatus(csvStatus);
      updateCsvDownloadLinks();
    } else if (currentPage === "diagnostics") {
      const [status, latest, controlHistory] = await Promise.all([
        fetchJson(`/api/status${statusQuery}`),
        fetchJson(`/api/telemetry/latest${suffix}`),
        fetchJson(`/api/control/history?limit=30${query ? `&${query}` : ""}`),
      ]);
      updateConnectionBanner(status);
      updateLatest(latest, status);
      renderControlHistory(controlHistory);
    } else {
      const [status, latest, controlHistory] = await Promise.all([
        fetchJson(`/api/status${statusQuery}`),
        fetchJson(`/api/telemetry/latest${suffix}`),
        fetchJson(`/api/control/history?limit=10${query ? `&${query}` : ""}`),
      ]);
      updateConnectionBanner(status);
      updateLatest(latest, status);
      renderControlHistory(controlHistory);
    }

    setText("#last-updated", `Làm mới lúc ${new Date().toLocaleTimeString("vi-VN")}`);
  } catch (error) {
    if (connection) connection.classList.remove("connected");
    if (connectionLabel) connectionLabel.textContent = "Không kết nối được máy chủ";
    deviceOnline = false;
    updateControlAvailability(null);
    console.error("Không thể tải dữ liệu dashboard:", error);
  } finally {
    refreshInFlight = false;
    if (!redirectingToLogin) {
      const intervalMs = currentPage === "settings" ? 5000 : currentPage === "database" ? 4000 : 2000;
      refreshTimerId = window.setTimeout(refreshDashboard, intervalMs);
    }
  }
}

function setSecurityMessage(text, isError = false) {
  if (!securityMessage) return;
  securityMessage.textContent = text;
  securityMessage.classList.toggle("is-error", isError);
}

function renderSelfSecurity(user) {
  if (!user) return;
  const hasEmail = Boolean(user.email);
  const totpOn = Boolean(user.totpEnabled);
  const activeMethods = [];
  if (hasEmail) activeMethods.push("Email OTP");
  if (totpOn) activeMethods.push("App Authenticator");

  setText("#settings-email", user.email ?? "Chưa gắn");
  setText("#settings-totp", totpOn ? "Đã kích hoạt" : "Chưa bật");
  if (typeof user.smtpConfigured === "boolean") {
    setText("#settings-smtp", user.smtpConfigured ? "Đã cấu hình SMTP" : "Chế độ terminal (.env)");
  }

  if (selfEmailInput && document.activeElement !== selfEmailInput) {
    selfEmailInput.value = user.email ?? "";
  }
  if (selfEmailBadge) {
    selfEmailBadge.textContent = hasEmail ? user.email : "Chưa gắn email";
    selfEmailBadge.classList.toggle("is-active-badge", hasEmail);
  }
  if (selfTotpBadge) {
    selfTotpBadge.textContent = totpOn ? "Đã kích hoạt" : "Chưa bật";
    selfTotpBadge.classList.toggle("is-active-badge", totpOn);
  }
  if (securityStatusPill) {
    securityStatusPill.classList.toggle("is-saved", activeMethods.length > 0);
    securityStatusPill.textContent = activeMethods.length > 0
      ? `Đang bật: ${activeMethods.join(" + ")}`
      : "Chưa bật bước 2";
  }
  if (totpDisableBtn) {
    totpDisableBtn.hidden = !totpOn;
  }
  if (totpSetupBtn) {
    totpSetupBtn.textContent = totpOn
      ? "Tạo lại mã QR Authenticator"
      : "Tạo mã QR thiết lập Authenticator";
  }
}

function applyUsersLockState(isAdmin) {
  if (!usersPanel) return;
  usersPanel.classList.toggle("is-locked", !isAdmin);
  if (usersLockBanner) {
    usersLockBanner.hidden = isAdmin;
  }
  for (const field of [newUsernameInput, newEmailInput, newPasswordInput, newRoleSelect, addUserSubmit]) {
    if (!field) continue;
    field.disabled = !isAdmin;
    field.setAttribute("aria-disabled", String(!isAdmin));
  }
  if (usersCountBadge) {
    usersCountBadge.classList.toggle("is-locked", !isAdmin);
    if (!isAdmin) {
      usersCountBadge.textContent = "Đã khóa · Chỉ Admin";
    }
  }
  if (!isAdmin) {
    if (usersList) {
      usersList.replaceChildren();
      const lockedItem = document.createElement("li");
      lockedItem.className = "event-empty is-locked-empty";
      lockedItem.textContent = "Danh sách và chức năng thêm/cấp quyền người dùng đã bị khóa đối với tài khoản Người dùng.";
      usersList.append(lockedItem);
    }
    setUsersMessage("Tài khoản hiện tại không có quyền Quản trị viên (Admin) nên không thể thêm hoặc cấp quyền người dùng.", true);
    setText("#settings-active-sessions", "Chỉ Admin");
    setText("#settings-db-path", "Chỉ Admin");
  } else {
    setUsersMessage("Thêm tài khoản, gán 1 email duy nhất hoặc cấp/thu hồi quyền Admin cho từng người dùng.");
  }
}

async function loadAuthUser() {
  try {
    const data = await fetchJson("/api/auth/me");
    if (!data?.authenticated) {
      redirectToLogin();
      return false;
    }
    currentAuthUser = data;
    const isAdmin = data.role === "admin";
    const roleLabel = isAdmin ? "Quản trị viên" : "Người dùng";
    const roleSuffix = isAdmin ? " · Admin" : "";
    if (authUsernameLabel) authUsernameLabel.textContent = `${data.username}${roleSuffix}`;
    if (authControlPill) authControlPill.textContent = `Đã xác thực · ${data.username}`;

    if (!isAdmin) {
      setText(
        "#overview-settings-hint",
        "Cài đặt email/Authenticator cho tài khoản của bạn (thêm người dùng bị khóa · chỉ Admin)."
      );
    }

    // Settings page info
    setText("#settings-username", data.username);
    setText("#settings-role", roleLabel);
    setText("#settings-role-badge", isAdmin ? "Admin" : "Người dùng");
    setText("#settings-expires", formatTime(data.expiresAt));
    renderSelfSecurity(data);
    if (data.appearance) {
      renderAppearanceControls(data.appearance);
    }

    if (usersPanel) {
      applyUsersLockState(isAdmin);
      if (isAdmin) {
        loadUsers();
      }
    }
    return true;
  } catch {
    return false;
  }
}

function setUsersMessage(text, isError = false) {
  if (!usersMessage) return;
  usersMessage.textContent = text;
  usersMessage.classList.toggle("is-error", isError);
}

async function requestUserApi(url, { method = "GET", body } = {}) {
  const options = {
    method,
    credentials: "same-origin",
    signal: AbortSignal.timeout(8000),
  };
  if (body !== undefined) {
    options.headers = { "content-type": "application/json" };
    options.body = JSON.stringify(body);
  }
  const response = await fetch(url, options);
  if (response.status === 401) {
    redirectToLogin();
    throw new Error("Phiên đăng nhập đã hết hạn.");
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(result.error ?? `Lỗi quản lý tài khoản (${response.status})`);
  }
  return result;
}

function renderUsers(users, meta = {}) {
  if (Number.isFinite(meta.activeSessions)) {
    setText("#settings-active-sessions", String(meta.activeSessions));
  }
  if (meta.databasePath) {
    const shortName = meta.databasePath.split("/").slice(-2).join("/");
    setText("#settings-db-path", shortName || meta.databasePath);
  }
  if (!usersList) return;
  usersList.replaceChildren();
  if (usersCountBadge) {
    usersCountBadge.textContent = `${users.length} tài khoản`;
  }
  if (!users || users.length === 0) {
    const empty = document.createElement("li");
    empty.className = "event-empty";
    empty.textContent = "Chưa có tài khoản nào trong cơ sở dữ liệu.";
    usersList.append(empty);
    return;
  }

  for (const user of users) {
    const isSelf = currentAuthUser && user.id === currentAuthUser.userId;
    const isAdmin = user.role === "admin";
    const item = document.createElement("li");
    item.className = isAdmin ? "user-item is-admin" : "user-item";

    const info = document.createElement("div");
    info.className = "user-item-info";

    const titleRow = document.createElement("div");
    titleRow.className = "event-title-row";

    const nameEl = document.createElement("strong");
    nameEl.className = "user-item-name";
    nameEl.textContent = user.username;

    const roleBadge = document.createElement("span");
    roleBadge.className = isAdmin ? "event-badge" : "event-badge is-user-role";
    roleBadge.textContent = isAdmin ? "Admin" : "Người dùng";

    titleRow.append(nameEl, roleBadge);
    if (user.totpEnabled) {
      const totpTag = document.createElement("span");
      totpTag.className = "chip chip-subtle";
      totpTag.textContent = "App 2FA";
      titleRow.append(totpTag);
    }
    if (isSelf) {
      const selfTag = document.createElement("span");
      selfTag.className = "chip chip-subtle";
      selfTag.textContent = "Đang dùng";
      titleRow.append(selfTag);
    }

    const metaLine = document.createElement("div");
    metaLine.className = "hint";
    const emailPart = user.email ? `Email: ${user.email}` : "Chưa gắn email";
    const loginText = user.lastLoginAt ? formatTime(user.lastLoginAt) : "Chưa đăng nhập";
    metaLine.textContent = `${emailPart} · Đăng nhập gần nhất: ${loginText}`;

    info.append(titleRow, metaLine);

    const actions = document.createElement("div");
    actions.className = "user-item-actions";

    const roleBtn = document.createElement("button");
    roleBtn.type = "button";
    roleBtn.className = isAdmin ? "button warning user-action-btn" : "button secondary user-action-btn";
    roleBtn.textContent = isAdmin ? "Hạ User" : "Cấp Admin";
    roleBtn.disabled = Boolean(isSelf);
    if (isSelf) {
      roleBtn.title = "Không thể tự đổi quyền tài khoản đang đăng nhập";
    }
    roleBtn.addEventListener("click", async () => {
      const nextRole = isAdmin ? "user" : "admin";
      const confirmMsg = isAdmin
        ? `Hạ quyền tài khoản "${user.username}" từ Admin xuống Người dùng thường?`
        : `Cấp quyền Quản trị viên (Admin) cho tài khoản "${user.username}"?`;
      if (!window.confirm(confirmMsg)) return;
      roleBtn.disabled = true;
      try {
        const result = await requestUserApi(`/api/users/${user.id}/role`, {
          method: "PATCH",
          body: { role: nextRole },
        });
        renderUsers(result.users);
        setUsersMessage(
          nextRole === "admin"
            ? `Đã cấp quyền Quản trị viên (Admin) cho "${user.username}".`
            : `Đã hạ quyền "${user.username}" xuống Người dùng thường.`
        );
      } catch (error) {
        setUsersMessage(error.message, true);
        roleBtn.disabled = false;
      }
    });

    const emailBtn = document.createElement("button");
    emailBtn.type = "button";
    emailBtn.className = "button secondary user-action-btn";
    emailBtn.textContent = "Email";
    emailBtn.addEventListener("click", async () => {
      const nextEmail = window.prompt(
        `Nhập 1 địa chỉ email duy nhất cho tài khoản "${user.username}" (để trống để gỡ email):`,
        user.email ?? ""
      );
      if (nextEmail === null) return;
      emailBtn.disabled = true;
      try {
        const result = await requestUserApi(`/api/users/${user.id}/email`, {
          method: "PATCH",
          body: { email: nextEmail },
        });
        renderUsers(result.users);
        if (isSelf && currentAuthUser) {
          currentAuthUser.email = result.user.email;
          renderSelfSecurity(currentAuthUser);
        }
        setUsersMessage(
          result.user.email
            ? `Đã gán email "${result.user.email}" cho tài khoản "${user.username}".`
            : `Đã gỡ email khỏi tài khoản "${user.username}".`
        );
      } catch (error) {
        setUsersMessage(error.message, true);
      } finally {
        emailBtn.disabled = false;
      }
    });

    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "button secondary user-action-btn";
    resetBtn.textContent = "Đổi MK";
    resetBtn.addEventListener("click", async () => {
      const nextPassword = window.prompt(`Nhập mật khẩu mới cho tài khoản "${user.username}" (tối thiểu 4 ký tự):`);
      if (nextPassword === null) return;
      if (nextPassword.length < 4) {
        setUsersMessage("Mật khẩu mới phải có ít nhất 4 ký tự.", true);
        return;
      }
      resetBtn.disabled = true;
      try {
        const result = await requestUserApi(`/api/users/${user.id}/password`, {
          method: "PATCH",
          body: { password: nextPassword },
        });
        renderUsers(result.users);
        setUsersMessage(`Đã cập nhật mật khẩu cho tài khoản "${user.username}".`);
      } catch (error) {
        setUsersMessage(error.message, true);
      } finally {
        resetBtn.disabled = false;
      }
    });

    const deleteBtn = document.createElement("button");
    deleteBtn.type = "button";
    deleteBtn.className = "button danger user-action-btn";
    deleteBtn.textContent = "Xóa";
    deleteBtn.disabled = Boolean(isSelf);
    if (isSelf) {
      deleteBtn.title = "Không thể tự xóa tài khoản đang đăng nhập";
    }
    deleteBtn.addEventListener("click", async () => {
      if (!window.confirm(`Bạn có chắc muốn xóa tài khoản "${user.username}" không? Mọi phiên đăng nhập của tài khoản này sẽ bị hủy ngay lập tức.`)) {
        return;
      }
      deleteBtn.disabled = true;
      try {
        const result = await requestUserApi(`/api/users/${user.id}`, { method: "DELETE" });
        renderUsers(result.users);
        setUsersMessage(`Đã xóa tài khoản "${user.username}" khỏi cơ sở dữ liệu.`);
      } catch (error) {
        setUsersMessage(error.message, true);
        deleteBtn.disabled = false;
      }
    });

    actions.append(roleBtn, emailBtn, resetBtn, deleteBtn);
    item.append(info, actions);
    usersList.append(item);
  }
}

async function loadUsers() {
  try {
    const result = await requestUserApi("/api/users");
    renderUsers(result.users, {
      activeSessions: result.activeSessions,
      databasePath: result.databasePath,
    });
  } catch (error) {
    setUsersMessage(error.message, true);
  }
}

async function performLogout(triggerButton) {
  if (triggerButton) {
    triggerButton.disabled = true;
    triggerButton.textContent = "Đang thoát...";
  }
  try {
    await fetch("/api/auth/logout", {
      method: "POST",
      credentials: "same-origin",
      signal: AbortSignal.timeout(5000),
    });
  } finally {
    redirectToLogin();
  }
}

plantFilter?.addEventListener("change", () => {
  sessionStorage.setItem(PLANT_STORAGE_KEY, plantFilter.value);
  modeChangePending = false;
  thresholdsChangePending = false;
  updateCsvDownloadLinks();
  refreshDashboard();
});

for (const element of [csvEnabledSelect, csvIntervalInput, csvPlantSelect, csvStartTimeInput, csvEndTimeInput]) {
  if (!element) continue;
  element.addEventListener("input", () => {
    csvFormDirty = true;
    if (element === csvIntervalInput) syncPresetChips();
  });
  element.addEventListener("change", () => {
    csvFormDirty = true;
    if (element === csvIntervalInput) syncPresetChips();
  });
}

for (const chip of presetChips) {
  chip.addEventListener("click", () => {
    if (!csvIntervalInput) return;
    csvIntervalInput.value = chip.dataset.csvInterval ?? "10";
    csvFormDirty = true;
    syncPresetChips();
  });
}

document.querySelector("#csv-save-config")?.addEventListener("click", async () => {
  if (csvMessage) {
    csvMessage.textContent = "Đang lưu cấu hình CSV...";
    csvMessage.classList.remove("is-error");
  }
  try {
    const updated = await postCsvAction("/api/csv/config", {
      enabled: csvEnabledSelect.value === "true",
      intervalSeconds: Number(csvIntervalInput.value),
      plantId: csvPlantSelect.value,
      startTime: csvStartTimeInput.value,
      endTime: csvEndTimeInput.value,
    });
    csvFormDirty = false;
    renderCsvStatus(updated);
    if (csvMessage) {
      csvMessage.textContent = updated.enabled
        ? `Đã bật tự động lưu CSV (chu kỳ ${updated.intervalSeconds}s${updated.startTime || updated.endTime ? `, khung giờ ${updated.startTime || "00:00"} - ${updated.endTime || "23:59"}` : ""}).`
        : "Đã tắt tự động lưu CSV. Bạn vẫn có thể bấm Lưu ngay bất cứ lúc nào.";
    }
  } catch (error) {
    if (csvMessage) {
      csvMessage.textContent = error.message;
      csvMessage.classList.add("is-error");
    }
  }
});

document.querySelector("#csv-save-now")?.addEventListener("click", async () => {
  if (csvMessage) {
    csvMessage.textContent = "Đang lưu dòng dữ liệu mới nhất vào CSV...";
    csvMessage.classList.remove("is-error");
  }
  try {
    const result = await postCsvAction("/api/csv/save-now", {
      plantId: selectedPlantId() || csvPlantSelect?.value || "",
    });
    renderCsvStatus(result.status);
    if (csvMessage) {
      csvMessage.textContent = `Đã lưu thêm 1 dòng vào file CSV (Chậu ${result.record.plant_id}, đất ${result.record.soil ?? "--"}%).`;
    }
  } catch (error) {
    if (csvMessage) {
      csvMessage.textContent = error.message;
      csvMessage.classList.add("is-error");
    }
  }
});

document.querySelector("#csv-clear")?.addEventListener("click", async () => {
  if (!window.confirm("Bạn có chắc muốn xóa toàn bộ các dòng trong file CSV đã ghi không? (Dữ liệu trong SQLite DB vẫn giữ nguyên)")) {
    return;
  }
  if (csvMessage) {
    csvMessage.textContent = "Đang xóa nội dung file CSV...";
    csvMessage.classList.remove("is-error");
  }
  try {
    const result = await postCsvAction("/api/csv/clear");
    renderCsvStatus(result.status);
    if (csvMessage) {
      csvMessage.textContent = "Đã làm trống file CSV (giữ lại dòng tiêu đề cột).";
    }
  } catch (error) {
    if (csvMessage) {
      csvMessage.textContent = error.message;
      csvMessage.classList.add("is-error");
    }
  }
});

document.querySelector("#mode-select")?.addEventListener("change", () => {
  modeChangePending = true;
});
document.querySelector("#low-threshold")?.addEventListener("input", () => {
  thresholdsChangePending = true;
});
document.querySelector("#high-threshold")?.addEventListener("input", () => {
  thresholdsChangePending = true;
});

addUserForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (currentAuthUser?.role !== "admin") {
    setUsersMessage("Chức năng thêm người dùng đã bị khóa. Chỉ Quản trị viên (Admin) mới có quyền thực hiện.", true);
    return;
  }
  const username = newUsernameInput.value.trim();
  const email = newEmailInput ? newEmailInput.value.trim() : "";
  const password = newPasswordInput.value;
  const role = newRoleSelect.value;

  if (!username || !password) {
    setUsersMessage("Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu.", true);
    return;
  }

  addUserSubmit.disabled = true;
  setUsersMessage("Đang thêm tài khoản mới vào cơ sở dữ liệu...");
  try {
    const result = await requestUserApi("/api/users", {
      method: "POST",
      body: { username, email, password, role },
    });
    renderUsers(result.users);
    newUsernameInput.value = "";
    if (newEmailInput) newEmailInput.value = "";
    newPasswordInput.value = "";
    newRoleSelect.value = "user";
    const emailNote = result.user.email ? ` · Email: ${result.user.email}` : "";
    setUsersMessage(`Đã thêm tài khoản "${result.user.username}" (${result.user.role === "admin" ? "Quản trị viên" : "Người dùng"}${emailNote}).`);
  } catch (error) {
    setUsersMessage(error.message, true);
  } finally {
    addUserSubmit.disabled = false;
  }
});

selfEmailForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!selfEmailInput || !selfEmailSave) return;
  selfEmailSave.disabled = true;
  setSecurityMessage("Đang lưu địa chỉ email xác thực...");
  try {
    const result = await requestUserApi("/api/auth/email", {
      method: "PATCH",
      body: { email: selfEmailInput.value.trim() },
    });
    currentAuthUser = { ...currentAuthUser, ...result.user };
    renderSelfSecurity(currentAuthUser);
    if (currentAuthUser.role === "admin" && usersPanel) {
      loadUsers();
    }
    setSecurityMessage(
      result.user.email
        ? `Đã liên kết email duy nhất "${result.user.email}". Lần đăng nhập tiếp theo sẽ yêu cầu mã xác thực gửi về email này.`
        : "Đã gỡ địa chỉ email khỏi tài khoản của bạn."
    );
  } catch (error) {
    setSecurityMessage(error.message, true);
  } finally {
    selfEmailSave.disabled = false;
  }
});

totpSetupBtn?.addEventListener("click", async () => {
  totpSetupBtn.disabled = true;
  setSecurityMessage("Đang tạo mã QR cho ứng dụng Authenticator...");
  try {
    const setup = await requestUserApi("/api/auth/totp/setup", { method: "POST" });
    if (totpQrWrap) {
      const parser = new DOMParser();
      const svgDoc = parser.parseFromString(setup.qrSvg, "image/svg+xml");
      totpQrWrap.replaceChildren(svgDoc.documentElement);
    }
    if (totpSecretCode) totpSecretCode.textContent = setup.secret;
    if (totpSetupBox) totpSetupBox.hidden = false;
    if (totpConfirmCodeInput) {
      totpConfirmCodeInput.value = "";
      totpConfirmCodeInput.focus();
    }
    setSecurityMessage(`Hãy quét mã QR bằng ứng dụng Authenticator trên điện thoại (mục "${setup.issuer}") rồi nhập mã 6 số để kích hoạt.`);
  } catch (error) {
    setSecurityMessage(error.message, true);
  } finally {
    totpSetupBtn.disabled = false;
  }
});

totpCopySecretBtn?.addEventListener("click", async () => {
  const secret = totpSecretCode?.textContent?.trim();
  if (!secret || secret === "--") return;
  try {
    await navigator.clipboard.writeText(secret);
    setSecurityMessage("Đã sao chép khóa bí mật Authenticator vào clipboard.");
  } catch {
    setSecurityMessage(`Khóa thiết lập thủ công: ${secret}`);
  }
});

totpConfirmCodeInput?.addEventListener("input", () => {
  totpConfirmCodeInput.value = totpConfirmCodeInput.value.replace(/\D+/g, "").slice(0, 6);
});

totpConfirmForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const code = totpConfirmCodeInput?.value.trim() ?? "";
  if (!/^\d{6}$/.test(code)) {
    setSecurityMessage("Vui lòng nhập đủ 6 chữ số từ ứng dụng Authenticator trên điện thoại.", true);
    return;
  }
  if (totpConfirmBtn) totpConfirmBtn.disabled = true;
  setSecurityMessage("Đang xác nhận mã 6 số từ ứng dụng Authenticator...");
  try {
    const result = await requestUserApi("/api/auth/totp/enable", {
      method: "POST",
      body: { code },
    });
    currentAuthUser = { ...currentAuthUser, ...result.user };
    renderSelfSecurity(currentAuthUser);
    if (totpSetupBox) totpSetupBox.hidden = true;
    if (currentAuthUser.role === "admin" && usersPanel) {
      loadUsers();
    }
    setSecurityMessage("Đã kích hoạt xác thực bằng ứng dụng Authenticator trên điện thoại (Auto Water Plants).");
  } catch (error) {
    setSecurityMessage(error.message, true);
  } finally {
    if (totpConfirmBtn) totpConfirmBtn.disabled = false;
  }
});

totpDisableBtn?.addEventListener("click", async () => {
  const codeOrPass = window.prompt(
    "Để tắt App Authenticator, hãy nhập mã 6 chữ số hiện tại trên điện thoại (hoặc nhập mật khẩu tài khoản của bạn):"
  );
  if (codeOrPass === null || !codeOrPass.trim()) return;
  const trimmed = codeOrPass.trim();
  const payload = /^\d{6}$/.test(trimmed) ? { code: trimmed } : { password: trimmed };
  totpDisableBtn.disabled = true;
  try {
    const result = await requestUserApi("/api/auth/totp/disable", {
      method: "POST",
      body: payload,
    });
    currentAuthUser = { ...currentAuthUser, ...result.user };
    renderSelfSecurity(currentAuthUser);
    if (totpSetupBox) totpSetupBox.hidden = true;
    if (currentAuthUser.role === "admin" && usersPanel) {
      loadUsers();
    }
    setSecurityMessage("Đã tắt xác thực bằng App Authenticator cho tài khoản của bạn.");
  } catch (error) {
    setSecurityMessage(error.message, true);
  } finally {
    totpDisableBtn.disabled = false;
  }
});

for (const filterEl of [dbDateSelect, dbLimitSelect, alertTypeFilter, alertDateFilter]) {
  filterEl?.addEventListener("change", () => refreshDashboard());
}

dbPruneBtn?.addEventListener("click", async () => {
  dbPruneBtn.disabled = true;
  if (dbPruneMessage) {
    dbPruneMessage.hidden = false;
    dbPruneMessage.classList.remove("is-error");
    dbPruneMessage.textContent = "Đang kiểm tra và xóa dữ liệu vượt quá 30 ngày...";
  }
  try {
    const result = await requestUserApi("/api/database/prune", { method: "POST" });
    if (dbPruneMessage) {
      dbPruneMessage.textContent = `Đã dọn dữ liệu trước ngày ${result.cutoffDate}: xóa ${result.deletedTelemetry} bản ghi độ ẩm, ${result.deletedControlEvents} nhật ký lệnh, ${result.deletedAlerts} cảnh báo.`;
    }
    refreshDashboard();
  } catch (error) {
    if (dbPruneMessage) {
      dbPruneMessage.hidden = false;
      dbPruneMessage.classList.add("is-error");
      dbPruneMessage.textContent = error.message;
    }
  } finally {
    dbPruneBtn.disabled = false;
  }
});

themeToggleButton?.addEventListener("click", async () => {
  const nextTheme = currentAppearance.theme === "light" ? "dark" : "light";
  renderAppearanceControls({ ...currentAppearance, theme: nextTheme });
  try {
    await saveAppearancePatch(
      { theme: nextTheme },
      nextTheme === "light" ? "Đã chuyển sang Chế độ Sáng (Light)." : "Đã chuyển sang Chế độ Tối (Dark)."
    );
  } catch (error) {
    setAppearanceMessage(error.message, true);
  }
});

for (const choiceBtn of [themeChoiceDark, themeChoiceLight]) {
  choiceBtn?.addEventListener("click", async () => {
    const nextTheme = choiceBtn.dataset.themeChoice === "light" ? "light" : "dark";
    renderAppearanceControls({ ...currentAppearance, theme: nextTheme });
    try {
      await saveAppearancePatch(
        { theme: nextTheme },
        nextTheme === "light" ? "Đã lưu Chế độ Sáng (Light)." : "Đã lưu Chế độ Tối (Dark)."
      );
    } catch (error) {
      setAppearanceMessage(error.message, true);
    }
  });
}

bgOpacityRange?.addEventListener("input", () => {
  const val = Number(bgOpacityRange.value);
  if (bgOpacityValue) bgOpacityValue.textContent = `${val}%`;
  renderAppearanceControls({ ...currentAppearance, bgOpacity: val });
});

bgOpacityRange?.addEventListener("change", async () => {
  const val = Number(bgOpacityRange.value);
  try {
    await saveAppearancePatch({ bgOpacity: val }, `Đã lưu độ mờ lớp phủ ảnh nền: ${val}%.`);
  } catch (error) {
    setAppearanceMessage(error.message, true);
  }
});

bgUploadBtn?.addEventListener("click", async () => {
  const file = bgFileInput?.files?.[0];
  if (!file) {
    setAppearanceMessage("Vui lòng chọn một file ảnh (PNG, JPG, WebP hoặc GIF) trước khi tải lên.", true);
    return;
  }
  if (file.size > 6 * 1024 * 1024) {
    setAppearanceMessage("Dung lượng ảnh quá lớn (tối đa 6MB).", true);
    return;
  }
  bgUploadBtn.disabled = true;
  setAppearanceMessage("Đang tải ảnh nền lên máy chủ...");
  try {
    const response = await fetch("/api/auth/appearance/background", {
      method: "POST",
      headers: { "content-type": file.type || "application/octet-stream" },
      credentials: "same-origin",
      body: file,
      signal: AbortSignal.timeout(15000),
    });
    if (response.status === 401) {
      redirectToLogin();
      return;
    }
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(result.error ?? `Không tải được ảnh nền (${response.status})`);
    }
    if (bgFileInput) bgFileInput.value = "";
    renderAppearanceControls(result.appearance);
    setAppearanceMessage("Đã cài ảnh nền mới cho toàn bộ giao diện web.");
  } catch (error) {
    setAppearanceMessage(error.message, true);
  } finally {
    bgUploadBtn.disabled = false;
  }
});

bgRemoveBtn?.addEventListener("click", async () => {
  if (!window.confirm("Bạn có muốn gỡ ảnh nền hiện tại và quay về nền mặc định không?")) {
    return;
  }
  bgRemoveBtn.disabled = true;
  try {
    const result = await requestUserApi("/api/auth/appearance/background", { method: "DELETE" });
    renderAppearanceControls(result.appearance);
    setAppearanceMessage("Đã gỡ ảnh nền và khôi phục giao diện nền mặc định.");
  } catch (error) {
    setAppearanceMessage(error.message, true);
  } finally {
    bgRemoveBtn.disabled = false;
  }
});

logoutButton?.addEventListener("click", () => performLogout(logoutButton));
settingsLogoutButton?.addEventListener("click", () => performLogout(settingsLogoutButton));

bindCommandButton("#send-mode", "mode", () => document.querySelector("#mode-select").value);
bindCommandButton("#pump-on", "pump", () => "on");
bindCommandButton("#pump-off", "pump", () => "off");
bindCommandButton("#pump-reset", "pump", () => "reset");
bindCommandButton("#send-threshold", "threshold", () => ({
  low: Number(document.querySelector("#low-threshold").value),
  high: Number(document.querySelector("#high-threshold").value),
}));

syncPresetChips();
loadAuthUser().then((ok) => {
  if (ok) refreshDashboard();
});
