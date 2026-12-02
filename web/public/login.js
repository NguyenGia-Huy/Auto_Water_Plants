const authSubtitle = document.querySelector("#auth-subtitle");
const loginForm = document.querySelector("#login-form");
const usernameInput = document.querySelector("#login-username");
const passwordInput = document.querySelector("#login-password");
const togglePasswordButton = document.querySelector("#toggle-password");
const submitButton = document.querySelector("#login-submit");
const errorBox = document.querySelector("#login-error");

const verifyForm = document.querySelector("#verify-form");
const tabEmail = document.querySelector("#tab-method-email");
const tabTotp = document.querySelector("#tab-method-totp");
const verifyHint = document.querySelector("#verify-hint");
const verifyCodeInput = document.querySelector("#verify-code");
const verifyErrorBox = document.querySelector("#verify-error");
const verifySubmitButton = document.querySelector("#verify-submit");
const resendEmailButton = document.querySelector("#resend-email-btn");
const verifyBackButton = document.querySelector("#verify-back-btn");

let activeChallenge = null;
let selectedMethod = "email";

function showError(target, message) {
  target.textContent = message;
  target.hidden = false;
}

function clearError(target) {
  target.textContent = "";
  target.hidden = true;
}

function updateVerifyHint() {
  if (!activeChallenge) return;
  if (selectedMethod === "email") {
    let text = `Mã xác thực 6 chữ số đã được gửi tới email ${activeChallenge.maskedEmail}.`;
    if (activeChallenge.emailDeliveryError) {
      text = `${activeChallenge.emailDeliveryError} Hãy chuyển sang tab App Authenticator hoặc thử gửi lại.`;
    } else if (activeChallenge.emailDeliveryMode === "console") {
      text += " (Chưa cấu hình SMTP trong .env — xem mã OTP tại terminal đang chạy server.)";
    }
    verifyHint.textContent = text;
    resendEmailButton.hidden = false;
  } else {
    verifyHint.textContent = "Mở ứng dụng Authenticator trên điện thoại (mục Auto Water Plants) và nhập mã 6 chữ số hiện tại.";
    resendEmailButton.hidden = true;
  }
}

function selectVerificationMethod(method) {
  selectedMethod = method;
  tabEmail.classList.toggle("is-active", method === "email");
  tabTotp.classList.toggle("is-active", method === "totp");
  clearError(verifyErrorBox);
  updateVerifyHint();
  verifyCodeInput.value = "";
  verifyCodeInput.focus();
}

function enterVerificationStep(challenge) {
  activeChallenge = challenge;
  loginForm.hidden = true;
  verifyForm.hidden = false;
  authSubtitle.textContent = `Bước 2: Xác thực người dùng (${challenge.username})`;

  const hasEmail = challenge.methods.includes("email");
  const hasTotp = challenge.methods.includes("totp");
  tabEmail.hidden = !hasEmail;
  tabTotp.hidden = !hasTotp;

  const initialMethod = (hasEmail && !challenge.emailDeliveryError) ? "email" : (hasTotp ? "totp" : "email");
  selectVerificationMethod(initialMethod);
}

function returnToLoginStep() {
  activeChallenge = null;
  verifyForm.hidden = true;
  loginForm.hidden = false;
  authSubtitle.textContent = "Đăng nhập để theo dõi độ ẩm đất và điều khiển hệ thống tưới";
  clearError(verifyErrorBox);
  clearError(errorBox);
  submitButton.disabled = false;
  submitButton.textContent = "Đăng nhập vào hệ thống";
  passwordInput.value = "";
  passwordInput.focus();
}

togglePasswordButton.addEventListener("click", () => {
  const showing = passwordInput.type === "text";
  passwordInput.type = showing ? "password" : "text";
  togglePasswordButton.textContent = showing ? "Hiện" : "Ẩn";
  togglePasswordButton.setAttribute("aria-label", showing ? "Hiện mật khẩu" : "Ẩn mật khẩu");
  togglePasswordButton.setAttribute("aria-pressed", String(!showing));
  passwordInput.focus();
});

for (const input of [usernameInput, passwordInput]) {
  input.addEventListener("input", () => clearError(errorBox));
}
verifyCodeInput.addEventListener("input", () => {
  verifyCodeInput.value = verifyCodeInput.value.replace(/\D+/g, "").slice(0, 6);
  clearError(verifyErrorBox);
});

tabEmail.addEventListener("click", () => selectVerificationMethod("email"));
tabTotp.addEventListener("click", () => selectVerificationMethod("totp"));
verifyBackButton.addEventListener("click", returnToLoginStep);

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearError(errorBox);

  const username = usernameInput.value.trim();
  const password = passwordInput.value;

  if (!username || !password) {
    showError(errorBox, "Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu.");
    (username ? passwordInput : usernameInput).focus();
    return;
  }

  submitButton.disabled = true;
  submitButton.textContent = "Đang kiểm tra...";

  try {
    const response = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ username, password }),
      signal: AbortSignal.timeout(12000),
    });

    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(result.error ?? "Đăng nhập thất bại. Vui lòng thử lại.");
    }

    if (result.requiresVerification) {
      enterVerificationStep(result);
      return;
    }

    if (!result.authenticated) {
      throw new Error(result.error ?? "Đăng nhập thất bại.");
    }

    window.location.replace("/");
  } catch (error) {
    showError(errorBox, error.message || "Không thể kết nối tới máy chủ.");
    submitButton.disabled = false;
    submitButton.textContent = "Đăng nhập vào hệ thống";
    passwordInput.select();
    passwordInput.focus();
  }
});

verifyForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearError(verifyErrorBox);
  if (!activeChallenge) {
    returnToLoginStep();
    return;
  }

  const code = verifyCodeInput.value.trim();
  if (!/^\d{6}$/.test(code)) {
    showError(verifyErrorBox, "Vui lòng nhập đủ 6 chữ số của mã xác thực.");
    verifyCodeInput.focus();
    return;
  }

  verifySubmitButton.disabled = true;
  verifySubmitButton.textContent = "Đang xác thực...";

  try {
    const response = await fetch("/api/auth/login/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({
        challengeId: activeChallenge.challengeId,
        method: selectedMethod,
        code,
      }),
      signal: AbortSignal.timeout(8000),
    });

    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.authenticated) {
      if (result.expired) {
        showError(verifyErrorBox, result.error ?? "Phiên xác thực đã hết hạn. Vui lòng đăng nhập lại.");
        verifySubmitButton.disabled = false;
        verifySubmitButton.textContent = "Xác nhận đăng nhập";
        return;
      }
      throw new Error(result.error ?? "Mã xác thực không đúng.");
    }

    window.location.replace("/");
  } catch (error) {
    showError(verifyErrorBox, error.message || "Không thể xác thực mã.");
    verifySubmitButton.disabled = false;
    verifySubmitButton.textContent = "Xác nhận đăng nhập";
    verifyCodeInput.select();
    verifyCodeInput.focus();
  }
});

resendEmailButton.addEventListener("click", async () => {
  if (!activeChallenge) return;
  clearError(verifyErrorBox);
  resendEmailButton.disabled = true;
  resendEmailButton.textContent = "Đang gửi...";
  try {
    const response = await fetch("/api/auth/login/resend-email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ challengeId: activeChallenge.challengeId }),
      signal: AbortSignal.timeout(12000),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(result.error ?? "Không gửi lại được mã Email.");
    }
    activeChallenge.emailDeliveryMode = result.emailDeliveryMode;
    activeChallenge.emailDeliveryError = null;
    updateVerifyHint();
    verifyHint.textContent = `Đã gửi lại mã mới tới ${result.maskedEmail}.${
      result.emailDeliveryMode === "console"
        ? " (Chưa cấu hình SMTP — xem mã tại terminal server.)"
        : ""
    }`;
  } catch (error) {
    showError(verifyErrorBox, error.message);
  } finally {
    resendEmailButton.disabled = false;
    resendEmailButton.textContent = "Gửi lại mã Email";
  }
});
