import net from "node:net";
import tls from "node:tls";

export function maskEmailAddress(email) {
  if (typeof email !== "string" || !email.includes("@")) return "";
  const [local, domain] = email.split("@");
  if (!local || !domain) return "";
  const visible = local.length <= 2 ? local[0] : local.slice(0, 2);
  return `${visible}***@${domain}`;
}

function encodeHeaderUtf8(value) {
  return `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

function dotStuff(body) {
  return body.replace(/\r?\n/g, "\r\n").replace(/^\./gm, "..");
}

function createLineReader(socket) {
  let buffer = "";
  const waiters = [];

  const onData = (chunk) => {
    buffer += chunk.toString("utf8");
    while (waiters.length > 0) {
      const idx = buffer.indexOf("\r\n");
      if (idx === -1) break;
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const { resolve } = waiters.shift();
      resolve(line);
    }
  };

  const onError = (error) => {
    while (waiters.length > 0) {
      const { reject } = waiters.shift();
      reject(error);
    }
  };

  const onClose = () => {
    while (waiters.length > 0) {
      const { reject } = waiters.shift();
      reject(new Error("Kết nối SMTP bị đóng đột ngột."));
    }
  };

  socket.on("data", onData);
  socket.on("error", onError);
  socket.on("close", onClose);

  function readLine() {
    const idx = buffer.indexOf("\r\n");
    if (idx !== -1) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      return Promise.resolve(line);
    }
    return new Promise((resolve, reject) => {
      waiters.push({ resolve, reject });
    });
  }

  async function readResponse() {
    const lines = [];
    while (true) {
      const line = await readLine();
      lines.push(line);
      if (/^\d{3} /.test(line) || line.length < 4) {
        const code = Number.parseInt(line.slice(0, 3), 10);
        return { code, lines };
      }
    }
  }

  function detach() {
    socket.off("data", onData);
    socket.off("error", onError);
    socket.off("close", onClose);
  }

  return { readResponse, detach };
}

async function sendSmtpCommand(socket, reader, command, expectedCodes) {
  if (command !== null) {
    socket.write(`${command}\r\n`);
  }
  const response = await reader.readResponse();
  if (!expectedCodes.includes(response.code)) {
    throw new Error(`SMTP lỗi (${response.code}): ${response.lines.join(" | ")}`);
  }
  return response;
}

export function createMailer(config = {}) {
  const host = (config.host ?? process.env.SMTP_HOST ?? "").trim();
  const port = Number(config.port ?? process.env.SMTP_PORT ?? 587);
  const secure = String(config.secure ?? process.env.SMTP_SECURE ?? (port === 465 ? "true" : "false")).toLowerCase() === "true";
  const user = (config.user ?? process.env.SMTP_USER ?? "").trim();
  const pass = config.pass ?? process.env.SMTP_PASS ?? "";
  const from = (config.from ?? process.env.SMTP_FROM ?? user ?? "no-reply@auto-water-plants.local").trim();
  const timeoutMs = Number(config.timeoutMs ?? 10000);

  const smtpConfigured = Boolean(host && Number.isInteger(port) && port > 0 && user && pass);

  async function sendViaSmtp({ to, subject, text }) {
    let socket = secure
      ? tls.connect({ host, port, servername: host })
      : net.connect({ host, port });

    socket.setTimeout(timeoutMs, () => {
      socket.destroy(new Error("Quá thời gian kết nối máy chủ SMTP."));
    });

    await new Promise((resolve, reject) => {
      const eventName = secure ? "secureConnect" : "connect";
      socket.once(eventName, resolve);
      socket.once("error", reject);
    });

    let reader = createLineReader(socket);
    try {
      await sendSmtpCommand(socket, reader, null, [220]);
      const ehloRes = await sendSmtpCommand(socket, reader, "EHLO auto-water-plants.local", [250]);

      if (!secure && ehloRes.lines.some((line) => /STARTTLS/i.test(line))) {
        await sendSmtpCommand(socket, reader, "STARTTLS", [220]);
        reader.detach();
        socket = tls.connect({ socket, servername: host });
        await new Promise((resolve, reject) => {
          socket.once("secureConnect", resolve);
          socket.once("error", reject);
        });
        reader = createLineReader(socket);
        await sendSmtpCommand(socket, reader, "EHLO auto-water-plants.local", [250]);
      }

      await sendSmtpCommand(socket, reader, "AUTH LOGIN", [334]);
      await sendSmtpCommand(socket, reader, Buffer.from(user, "utf8").toString("base64"), [334]);
      await sendSmtpCommand(socket, reader, Buffer.from(pass, "utf8").toString("base64"), [235]);

      await sendSmtpCommand(socket, reader, `MAIL FROM:<${from}>`, [250]);
      await sendSmtpCommand(socket, reader, `RCPT TO:<${to}>`, [250, 251]);
      await sendSmtpCommand(socket, reader, "DATA", [354]);

      const message = [
        `From: Auto Water Plants <${from}>`,
        `To: <${to}>`,
        `Subject: ${encodeHeaderUtf8(subject)}`,
        `Date: ${new Date().toUTCString()}`,
        "MIME-Version: 1.0",
        "Content-Type: text/plain; charset=utf-8",
        "Content-Transfer-Encoding: 8bit",
        "",
        dotStuff(text),
        ".",
      ].join("\r\n");

      await sendSmtpCommand(socket, reader, message, [250]);
      try {
        await sendSmtpCommand(socket, reader, "QUIT", [221]);
      } catch {
        // Ignore quit errors after accepted message
      }
    } finally {
      reader.detach();
      socket.end();
    }
  }

  async function sendVerificationEmail({ to, username, code, expiresMinutes = 5 }) {
    const maskedTo = maskEmailAddress(to);
    const subject = `[Auto Water Plants] Mã xác thực đăng nhập: ${code}`;
    const text = [
      `Xin chào ${username},`,
      "",
      `Mã xác thực đăng nhập Auto Water Plants của bạn là: ${code}`,
      `Mã có hiệu lực trong ${expiresMinutes} phút. Không chia sẻ mã này với người khác.`,
      "",
      "Nếu bạn không yêu cầu đăng nhập, hãy bỏ qua email này và đổi mật khẩu tài khoản.",
    ].join("\n");

    if (!smtpConfigured) {
      console.info("============================================================");
      console.info(`[mail] SMTP chưa cấu hình trong .env (chế độ test nội bộ)`);
      console.info(`[mail] Tài khoản: ${username} | Email: ${to}`);
      console.info(`[mail] Mã xác thực Email OTP: ${code} (hết hạn sau ${expiresMinutes} phút)`);
      console.info("============================================================");
      return {
        sent: true,
        mode: "console",
        maskedTo,
      };
    }

    await sendViaSmtp({ to, subject, text });
    return {
      sent: true,
      mode: "smtp",
      maskedTo,
    };
  }

  return {
    smtpConfigured,
    sendVerificationEmail,
  };
}
