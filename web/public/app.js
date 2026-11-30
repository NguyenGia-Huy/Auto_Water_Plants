const plantFilter = document.querySelector("#plant-filter");
const connection = document.querySelector("#connection");
const connectionLabel = document.querySelector("#connection-label");
const controlTokenInput = document.querySelector("#control-token");
const controlMessage = document.querySelector("#control-message");
const svgNamespace = "http://www.w3.org/2000/svg";
let deviceOnline = false;
let modeChangePending = false;
let thresholdsChangePending = false;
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
    const item = document.createElement("li");
    item.className = "event-item";

    const left = document.createElement("div");
    const sourceLabel = event.source === "web-auto" ? "Web Tự động (từ DB)" : "Web Thủ công";
    const strong = document.createElement("strong");
    strong.textContent = `${sourceLabel} · ${event.command}=${event.payload}`;
    const detail = document.createElement("div");
    detail.className = "hint";
    const soilPart = event.soil !== null && event.soil !== undefined ? `Đất ${event.soil}% · ` : "";
    detail.textContent = `${soilPart}${formatReason(event.reason)}`;
    left.append(strong, detail);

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

function drawChart(rows) {
  const chart = document.querySelector("#soil-chart");
  const emptyMessage = document.querySelector("#chart-empty");
  chart.replaceChildren();
  const samples = rows.filter((row) => Number.isFinite(row.soil));
  document.querySelector("#sample-count").textContent = `${samples.length} mẫu gần nhất`;

  if (samples.length === 0) {
    emptyMessage.hidden = false;
    return;
  }
  emptyMessage.hidden = true;

  for (const value of [0, 25, 50, 75, 100]) {
    const y = 210 - value * 1.8;
    chart.append(svgElement("line", { x1: 48, y1: y, x2: 704, y2: y, class: "grid-line" }));
    const label = svgElement("text", { x: 8, y: y + 4, class: "axis-label" });
    label.textContent = `${value}%`;
    chart.append(label);
  }

  const points = samples.map((row, index) => {
    const x = samples.length === 1 ? 376 : 48 + index * (656 / (samples.length - 1));
    const y = 210 - row.soil * 1.8;
    return `${x},${y}`;
  }).join(" ");
  chart.append(svgElement("polyline", { points, class: "soil-line" }));

  samples.forEach((row, index) => {
    const x = samples.length === 1 ? 376 : 48 + index * (656 / (samples.length - 1));
    const y = 210 - row.soil * 1.8;
    const point = svgElement("circle", { cx: x, cy: y, r: 3.5, class: "soil-point" });
    const title = svgElement("title");
    title.textContent = `${row.soil}% · ${formatTime(row.received_at)}`;
    point.append(title);
    chart.append(point);
  });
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
    const [status, latest, history, controlHistory] = await Promise.all([
      fetchJson(`/api/status${statusQuery}`),
      fetchJson(`/api/telemetry/latest${suffix}`),
      fetchJson(`/api/telemetry/history?limit=100${query ? `&${query}` : ""}`),
      fetchJson(`/api/control/history?limit=15${query ? `&${query}` : ""}`),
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
    drawChart(history);
    renderControlHistory(controlHistory);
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
  refreshDashboard();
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
});
bindCommandButton("#send-mode", "mode", () => document.querySelector("#mode-select").value);
bindCommandButton("#pump-on", "pump", () => "on");
bindCommandButton("#pump-off", "pump", () => "off");
bindCommandButton("#pump-reset", "pump", () => "reset");
bindCommandButton("#send-threshold", "threshold", () => ({
  low: Number(document.querySelector("#low-threshold").value),
  high: Number(document.querySelector("#high-threshold").value),
}));
refreshDashboard();
