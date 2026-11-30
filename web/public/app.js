const plantFilter = document.querySelector("#plant-filter");
const connection = document.querySelector("#connection");
const connectionLabel = document.querySelector("#connection-label");
const controlTokenInput = document.querySelector("#control-token");
const controlMessage = document.querySelector("#control-message");
const tokenStatusPill = document.querySelector("#token-status");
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
let csvAuthRequired = false;
let refreshInFlight = false;
let refreshTimerId = null;

function queryString() {
  const params = new URLSearchParams();
  if (plantFilter.value) params.set("plantId", plantFilter.value);
  return params.toString();
}

async function fetchJson(url, timeoutMs = 5000) {
  const response = await fetch(url, {
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  });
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
  element.textContent = value === null ? "--" : value ? positiveLabel : negativeLabel;
  element.classList.toggle("is-on", value === true);
  element.classList.toggle("is-off", value === false);
}

function setComponentState(element, value, labels = ["OK", "Lỗi"]) {
  element.textContent = value === null ? "--" : value ? labels[0] : labels[1];
  element.classList.toggle("is-on", value === true);
  element.classList.toggle("is-off", value === false);
}

function updateControlAvailability(data) {
  const canSend = Boolean(plantFilter.value) && deviceOnline;
  document.querySelector("#send-mode").disabled = !canSend;
  document.querySelector("#send-threshold").disabled = !canSend;
  document.querySelector("#pump-on").disabled = !canSend || data?.mode !== "manual";
  document.querySelector("#pump-off").disabled = !canSend || data?.mode !== "manual";
  document.querySelector("#pump-reset").disabled = !canSend;
}

function updateLatest(data) {
  if (!data) {
    document.querySelector("#soil-value").textContent = "--";
    document.querySelector("#soil-meter").style.width = "0%";
    document.querySelector("#soil-status").textContent = "Trạng thái đất (DB): --";
    setState(document.querySelector("#pump-state"), null, "ĐANG CHẠY", "ĐANG TẮT");
    setComponentState(document.querySelector("#soil-health"), null);
    setComponentState(document.querySelector("#pump-driver-state"), null);
    setComponentState(document.querySelector("#oled-state"), null);
    document.querySelector("#soil-time").textContent = "Chưa có dữ liệu";
    document.querySelector("#pump-mode").textContent = "Chế độ: --";
    document.querySelector("#alerts").textContent = "Cảnh báo: --";
    updateControlAvailability(null);
    return;
  }

  document.querySelector("#soil-value").textContent = data.soil ?? "--";
  document.querySelector("#soil-meter").style.width = `${Math.max(0, Math.min(100, data.soil ?? 0))}%`;
  document.querySelector("#soil-status").textContent = `Trạng thái đất (DB): ${formatSoilStatus(data.soil_status)}`;
  document.querySelector("#soil-time").textContent = `Cập nhật: ${formatTime(data.received_at)}`;
  setState(document.querySelector("#pump-state"), data.pump_on, "ĐANG CHẠY", "ĐANG TẮT");
  const modeText = data.mode === "auto"
    ? "Tự động (Web đọc DB)"
    : data.mode === "manual"
      ? "Thủ công"
      : (data.mode ?? "--");
  document.querySelector("#pump-mode").textContent = `Chế độ: ${modeText}`;
  document.querySelector("#alerts").textContent = `Cảnh báo: ${data.alerts ?? "--"}`;
  const soilState = document.querySelector("#soil-health");
  if (data.soil_init_ok === false) setComponentState(soilState, false, ["OK", "Khởi tạo lỗi"]);
  else if (data.soil_ok === null) setComponentState(soilState, null);
  else if (data.soil_real === false) setComponentState(soilState, true, ["Mô phỏng", "Lỗi"]);
  else setComponentState(soilState, data.soil_ok);
  setComponentState(document.querySelector("#pump-driver-state"), data.pump_gpio_ok);
  setComponentState(document.querySelector("#oled-state"), data.oled_ok);

  const modeSelect = document.querySelector("#mode-select");
  if (modeChangePending && data.mode === modeSelect.value) modeChangePending = false;
  if (!modeChangePending && document.activeElement !== modeSelect && data.mode) {
    modeSelect.value = data.mode;
  }
  const lowInput = document.querySelector("#low-threshold");
  const highInput = document.querySelector("#high-threshold");
  if (thresholdsChangePending
      && Number(lowInput.value) === data.low_threshold
      && Number(highInput.value) === data.high_threshold) {
    thresholdsChangePending = false;
  }
  for (const [id, value] of [
    ["low-threshold", data.low_threshold],
    ["high-threshold", data.high_threshold],
  ]) {
    const input = document.querySelector(`#${id}`);
    if (!thresholdsChangePending && document.activeElement !== input && value !== null) {
      input.value = value;
    }
  }
  updateControlAvailability(data);
}

async function sendCommand(command, value) {
  if (!plantFilter.value) {
    throw new Error("Hãy chọn một chậu cụ thể trước khi gửi lệnh.");
  }
  const token = sessionStorage.getItem("controlToken");
  if (!token) throw new Error("Hãy nhập và lưu CONTROL_TOKEN trước.");

  const response = await fetch("/api/commands", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ plantId: plantFilter.value, command, value }),
    signal: AbortSignal.timeout(8000),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? `Lỗi gửi lệnh (${response.status})`);
  controlMessage.textContent = `${result.message} (${result.topic})`;
  controlMessage.classList.remove("is-error");
}

function bindCommandButton(id, command, readValue) {
  document.querySelector(id).addEventListener("click", async () => {
    controlMessage.textContent = "Đang gửi lệnh...";
    controlMessage.classList.remove("is-error");
    try {
      await sendCommand(command, readValue());
    } catch (error) {
      if (command === "mode") modeChangePending = false;
      if (command === "threshold") thresholdsChangePending = false;
      controlMessage.textContent = error.message;
      controlMessage.classList.add("is-error");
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

function drawChart(rows, latest = null) {
  const chart = document.querySelector("#soil-chart");
  const emptyMessage = document.querySelector("#chart-empty");
  chart.replaceChildren();
  if (chartTooltip) chartTooltip.hidden = true;

  const samples = rows.filter((row) => Number.isFinite(row.soil));
  document.querySelector("#sample-count").textContent = `${samples.length} mẫu gần nhất`;

  if (samples.length === 0) {
    emptyMessage.hidden = false;
    return;
  }
  emptyMessage.hidden = true;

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
  if (plantFilter.value) {
    csvDownloadDbLink.href = `/api/csv/download?source=db&plantId=${encodeURIComponent(plantFilter.value)}`;
    csvDownloadDbLink.download = `plant-${plantFilter.value}-db.csv`;
  } else {
    csvDownloadDbLink.href = "/api/csv/download?source=db";
    csvDownloadDbLink.download = "plant-data-db.csv";
  }
}

function syncPresetChips() {
  const currentVal = String(csvIntervalInput.value ?? "").trim();
  for (const chip of presetChips) {
    chip.classList.toggle("is-active", chip.dataset.csvInterval === currentVal);
  }
}

function syncTokenPill() {
  if (!tokenStatusPill) return;
  const hasToken = Boolean(sessionStorage.getItem("controlToken"));
  tokenStatusPill.classList.toggle("is-saved", hasToken);
  tokenStatusPill.textContent = hasToken ? "Đã lưu token" : "Chưa nhập token";
}

function renderCsvStatus(csvStatus) {
  if (!csvStatus) return;
  csvAuthRequired = Boolean(csvStatus.authRequired);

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

  const lastPart = csvStatus.lastSavedAt
    ? `Lần lưu cuối: ${formatTime(csvStatus.lastSavedAt)}`
    : "Chưa lưu dòng nào";
  csvMeta.textContent = `Đã lưu ${csvStatus.rowCount} dòng (${formatBytes(csvStatus.fileSizeBytes)}) · ${lastPart} · File: ${csvStatus.filePath}`;

  if (!csvFormDirty) {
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
  const token = sessionStorage.getItem("controlToken") ?? "";
  if (csvAuthRequired && !token) {
    throw new Error("Hãy nhập và lưu CONTROL_TOKEN ở mục Điều khiển trước khi thay đổi cài đặt CSV.");
  }
  const headers = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;

  const response = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? `Lỗi thao tác CSV (${response.status})`);
  return result;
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
    const statusQuery = plantFilter.value ? `?plantId=${encodeURIComponent(plantFilter.value)}` : "";
    const [status, latest, history, controlHistory, csvStatus] = await Promise.all([
      fetchJson(`/api/status${statusQuery}`),
      fetchJson(`/api/telemetry/latest${suffix}`),
      fetchJson(`/api/telemetry/history?limit=100${query ? `&${query}` : ""}`),
      fetchJson(`/api/control/history?limit=15${query ? `&${query}` : ""}`),
      fetchJson("/api/csv/status"),
    ]);
    connection.classList.toggle("connected", status.mqttConnected);
    connectionLabel.textContent = status.mqttConnected ? "MQTT đã kết nối" : "Đang chờ MQTT";
    deviceOnline = status.mqttConnected && status.deviceStatus === "online";
    const deviceState = document.querySelector("#device-state");
    setState(deviceState, status.deviceStatus === null ? null : deviceOnline, "ONLINE", "OFFLINE");
    document.querySelector("#device-time").textContent = status.deviceStatus === null
      ? "Chưa nhận trạng thái từ ESP32"
      : `Trạng thái MQTT: ${status.deviceStatus}`;
    document.querySelector("#auto-decision").textContent = formatAutoDecision(status.autoDecision);
    updateLatest(latest);
    drawChart(history, latest);
    renderControlHistory(controlHistory);
    renderCsvStatus(csvStatus);
    updateCsvDownloadLinks();
    document.querySelector("#last-updated").textContent = `Làm mới lúc ${new Date().toLocaleTimeString("vi-VN")}`;
  } catch (error) {
    connection.classList.remove("connected");
    connectionLabel.textContent = "Không kết nối được máy chủ";
    deviceOnline = false;
    updateControlAvailability(null);
    console.error("Không thể tải dữ liệu dashboard:", error);
  } finally {
    refreshInFlight = false;
    refreshTimerId = window.setTimeout(refreshDashboard, 2000);
  }
}

plantFilter.addEventListener("change", () => {
  modeChangePending = false;
  thresholdsChangePending = false;
  updateCsvDownloadLinks();
  refreshDashboard();
});
for (const element of [csvEnabledSelect, csvIntervalInput, csvPlantSelect, csvStartTimeInput, csvEndTimeInput]) {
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
    csvIntervalInput.value = chip.dataset.csvInterval ?? "10";
    csvFormDirty = true;
    syncPresetChips();
  });
}
document.querySelector("#csv-save-config").addEventListener("click", async () => {
  csvMessage.textContent = "Đang lưu cấu hình CSV...";
  csvMessage.classList.remove("is-error");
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
    csvMessage.textContent = updated.enabled
      ? `Đã bật tự động lưu CSV (chu kỳ ${updated.intervalSeconds}s${updated.startTime || updated.endTime ? `, khung giờ ${updated.startTime || "00:00"} - ${updated.endTime || "23:59"}` : ""}).`
      : "Đã tắt tự động lưu CSV. Bạn vẫn có thể bấm Lưu ngay bất cứ lúc nào.";
  } catch (error) {
    csvMessage.textContent = error.message;
    csvMessage.classList.add("is-error");
  }
});
document.querySelector("#csv-save-now").addEventListener("click", async () => {
  csvMessage.textContent = "Đang lưu dòng dữ liệu mới nhất vào CSV...";
  csvMessage.classList.remove("is-error");
  try {
    const result = await postCsvAction("/api/csv/save-now", {
      plantId: plantFilter.value || csvPlantSelect.value || "",
    });
    renderCsvStatus(result.status);
    csvMessage.textContent = `Đã lưu thêm 1 dòng vào file CSV (Chậu ${result.record.plant_id}, đất ${result.record.soil ?? "--"}%).`;
  } catch (error) {
    csvMessage.textContent = error.message;
    csvMessage.classList.add("is-error");
  }
});
document.querySelector("#csv-clear").addEventListener("click", async () => {
  if (!window.confirm("Bạn có chắc muốn xóa toàn bộ các dòng trong file CSV đã ghi không? (Dữ liệu trong SQLite DB vẫn giữ nguyên)")) {
    return;
  }
  csvMessage.textContent = "Đang xóa nội dung file CSV...";
  csvMessage.classList.remove("is-error");
  try {
    const result = await postCsvAction("/api/csv/clear");
    renderCsvStatus(result.status);
    csvMessage.textContent = "Đã làm trống file CSV (giữ lại dòng tiêu đề cột).";
  } catch (error) {
    csvMessage.textContent = error.message;
    csvMessage.classList.add("is-error");
  }
});
document.querySelector("#mode-select").addEventListener("change", () => {
  modeChangePending = true;
});
document.querySelector("#low-threshold").addEventListener("input", () => {
  thresholdsChangePending = true;
});
document.querySelector("#high-threshold").addEventListener("input", () => {
  thresholdsChangePending = true;
});
document.querySelector("#save-token").addEventListener("click", () => {
  const token = controlTokenInput.value.trim();
  if (!token) {
    sessionStorage.removeItem("controlToken");
    controlMessage.textContent = "Đã xóa token khỏi phiên trình duyệt.";
  } else {
    sessionStorage.setItem("controlToken", token);
    controlMessage.textContent = "Token đã lưu trong phiên trình duyệt hiện tại.";
  }
  controlTokenInput.value = "";
  controlMessage.classList.remove("is-error");
  syncTokenPill();
});
bindCommandButton("#send-mode", "mode", () => document.querySelector("#mode-select").value);
bindCommandButton("#pump-on", "pump", () => "on");
bindCommandButton("#pump-off", "pump", () => "off");
bindCommandButton("#pump-reset", "pump", () => "reset");
bindCommandButton("#send-threshold", "threshold", () => ({
  low: Number(document.querySelector("#low-threshold").value),
  high: Number(document.querySelector("#high-threshold").value),
}));
syncTokenPill();
syncPresetChips();
refreshDashboard();
