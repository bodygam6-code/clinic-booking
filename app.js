/**
 * Clinic booking page.
 *
 * Flow:
 *   1. Patient fills the form (validated before submit).
 *   2. Payload is sent as JSON to the n8n webhook.
 *   3. The workflow reply decides what the patient sees:
 *        - available: true  → success screen (with the workflow's message)
 *        - available: false → unavailable screen with suggested times
 */
(function () {
  "use strict";

  /* ==========================================================
     Configuration
     ========================================================== */

  /**
   * Booking webhooks — every booking is sent to ALL URLs in this list.
   * Paste a teammate's webhook URL as another line to mirror bookings.
   */
  const WEBHOOK_URLS = [
    "https://n8n-3xa6.srv2188296.hstgr.cloud/webhook/clinic-booking",
  ];

  const VALIDATION_RULES = {
    name: {
      isValid: (value) => value.length >= 3,
    },
    phone: {
      isValid: (value) => /^01[0125][0-9]{8}$/.test(value),
    },
    date: {
      isValid: (value) => value !== "" && value >= todayISO(),
    },
    time: {
      isValid: (value) => isBookableTime(value),
    },
    age: {
      isValid: (value) => value !== "" && Number(value) >= 0 && Number(value) <= 120,
    },
    email: {
      // Optional: valid only when filled, empty is fine.
      isValid: (value) => value === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value),
    },
    service: {
      isValid: (value) => value.length >= 2,
    },
    gender: {
      isValid: () => getSelectedGender() !== null,
    },
    address: {
      isValid: (value) => value.length >= 3,
    },
  };

  const SUBMIT_BUTTON_LABEL = "✅ تأكيد الحجز";
  const SENDING_BUTTON_LABEL = "جاري إرسال الحجز...";
  const FALLBACK_UNAVAILABLE_MESSAGE = "الوقت المطلوب غير متاح، جرّب وقت تاني.";
  const FALLBACK_ERROR_MESSAGE =
    "اتأكد من اتصالك بالإنترنت وحاول تاني، أو تواصل مع العيادة مباشرة.";

  /** Working hours the n8n workflow accepts (24h, 30-minute slots). */
  const OPENING_TIME = "10:00";
  const CLOSING_TIME = "19:30";
  const SLOT_MINUTES = 30;

  /* ==========================================================
     DOM references
     ========================================================== */

  const dom = {
    form: document.getElementById("booking-form"),
    submitButton: document.getElementById("submit-button"),
    dateInput: document.getElementById("date"),
    timeInput: document.getElementById("time"),

    sections: {
      booking: document.getElementById("booking-section"),
      success: document.getElementById("success-screen"),
      unavailable: document.getElementById("unavailable-screen"),
      error: document.getElementById("error-screen"),
    },
    successDetails: document.getElementById("success-details"),
    unavailableDetails: document.getElementById("unavailable-details"),
    errorDetails: document.getElementById("error-details"),
    suggestionsBox: document.getElementById("suggestions-box"),
    suggestionsList: document.getElementById("suggestions-list"),
  };

  /* ==========================================================
     Helpers
     ========================================================== */

  /** Returns today's date as "YYYY-MM-DD" in local time. */
  function todayISO() {
    const now = new Date();
    const local = now.getTime() - now.getTimezoneOffset() * 60000;
    return new Date(local).toISOString().split("T")[0];
  }

  function getSelectedGender() {
    const checked = dom.form.querySelector('input[name="gender"]:checked');
    return checked ? checked.value : null;
  }

  /** True when the time is inside working hours and on a 30-minute slot. */
  function isBookableTime(value) {
    if (!/^\d{2}:\d{2}$/.test(value)) return false;
    if (value < OPENING_TIME || value > CLOSING_TIME) return false;

    const [, minutes] = value.split(":").map(Number);
    return minutes % SLOT_MINUTES === 0;
  }

  function readFormValues() {
    return {
      name: dom.form.name.value.trim(),
      phone: dom.form.phone.value.trim(),
      date: dom.form.date.value,
      time: dom.form.time.value,
      age: dom.form.age.value,
      gender: getSelectedGender(),
      address: dom.form.address.value.trim(),
      email: dom.form.email.value.trim(),
      service: dom.form.service.value.trim(),
    };
  }

  /** Builds the JSON payload sent to n8n. */
  function buildPayload(values) {
    return {
      event: "clinic_booking",
      ...values,
      submittedAt: new Date().toLocaleString("ar-EG"),
      source: "QR-Code",
    };
  }

  /* ==========================================================
     API — n8n webhooks (sent to every URL in WEBHOOK_URLS)
     ========================================================== */

  /** Error thrown when a webhook response carries no usable workflow reply. */
  class WebhookError extends Error {
    constructor(status, reply) {
      super(`Webhook responded with HTTP ${status}`);
      this.name = "WebhookError";
      this.reply = reply;
    }
  }

  /** True for bodies the workflow sends on purpose (success, slot, validation). */
  function isWorkflowReply(reply) {
    return (
      Boolean(reply) &&
      (typeof reply.available === "boolean" || typeof reply.success === "boolean")
    );
  }

  /** Sends the payload to one webhook and returns its JSON reply. */
  async function deliverBooking(url, payload) {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        // Skips ngrok's free-tier browser warning page (ERR_NGROK_6024)
        "ngrok-skip-browser-warning": "clinic-booking-page",
      },
      body: JSON.stringify(payload),
    });

    const reply = await parseJsonOrNull(response);

    // A "slot unavailable" or "validation" reply may come with a 4xx status,
    // but it is still a real answer from the workflow — keep it.
    if (!response.ok && !isWorkflowReply(reply)) {
      throw new WebhookError(response.status, reply);
    }

    return reply;
  }

  async function parseJsonOrNull(response) {
    try {
      return await response.json();
    } catch {
      return null;
    }
  }

  /**
   * Sends the booking to all webhooks in parallel.
   * Returns the first meaningful workflow reply, or null.
   * Succeeds if at least one copy is delivered; reports the rest.
   */
  async function sendBooking(payload) {
    const results = await Promise.allSettled(
      WEBHOOK_URLS.map((url) => deliverBooking(url, payload))
    );

    results
      .filter((result) => result.status === "rejected")
      .forEach((result) => console.warn("A webhook copy failed:", result.reason));

    const replies = results
      .filter((result) => result.status === "fulfilled")
      .map((result) => result.value)
      .filter(Boolean);

    if (replies.length === 0) {
      const anyDelivered = results.some((result) => result.status === "fulfilled");
      if (!anyDelivered) {
        throw new Error("No webhook accepted the booking");
      }
    }

    return replies.find(isWorkflowReply) || null;
  }

  /* ==========================================================
     UI
     ========================================================== */

  function showSection(name) {
    Object.entries(dom.sections).forEach(([key, section]) => {
      section.hidden = key !== name;
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function setFieldError(fieldName, hasError) {
    // Radio groups come back as a RadioNodeList — it has no classList,
    // so only single-input controls get the invalid styling.
    const control = dom.form.elements[fieldName];
    if (control && control.classList) {
      control.classList.toggle("form__input--invalid", hasError);
    }

    const message = dom.form.querySelector(`[data-error-for="${fieldName}"]`);
    if (message) {
      message.classList.toggle("form__error--visible", hasError);
    }
  }

  function clearFieldError(input) {
    setFieldError(input.name, false);
  }

  function setSending(isSending) {
    dom.submitButton.disabled = isSending;
    dom.submitButton.innerHTML = isSending
      ? '<span class="form__spinner"></span>' + SENDING_BUTTON_LABEL
      : SUBMIT_BUTTON_LABEL;
  }

  /** Shows the success screen, preferring the workflow's own message. */
  function showSuccess(payload, reply) {
    dom.successDetails.textContent = reply?.message
      ? reply.message
      : `يا هلا ${payload.name} 👋 هنتواصل معاك على ${payload.phone} ` +
        `لتأكيد موعد يوم ${payload.date} الساعة ${payload.time}.`;
    showSection("success");
  }

  /** Shows the unavailable screen with clickable alternative times. */
  function showUnavailable(reply) {
    dom.unavailableDetails.textContent = reply?.message || FALLBACK_UNAVAILABLE_MESSAGE;

    const suggestions = Array.isArray(reply?.suggestions) ? reply.suggestions : [];
    renderSuggestions(suggestions);

    showSection("unavailable");
  }

  function renderSuggestions(suggestions) {
    dom.suggestionsList.replaceChildren();

    suggestions
      .filter((slot) => slot && slot.time)
      .forEach((slot) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "suggestion-btn";
        button.textContent = slot.label || slot.time;
        button.addEventListener("click", () => chooseSuggestedTime(slot.time));
        dom.suggestionsList.appendChild(button);
      });

    dom.suggestionsBox.hidden = dom.suggestionsList.childElementCount === 0;
  }

  /** Applies a suggested slot and returns the patient to the form. */
  function chooseSuggestedTime(time) {
    dom.timeInput.value = time;
    showSection("booking");
    dom.timeInput.focus();
    dom.timeInput.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  /** Shows the error screen, optionally with the workflow's validation message. */
  function showError(message) {
    dom.errorDetails.textContent = message || FALLBACK_ERROR_MESSAGE;
    showSection("error");
  }

  /** True when the workflow rejected the slot and offered alternatives. */
  function hasSuggestedSlots(reply) {
    return Boolean(reply) && Array.isArray(reply.suggestions) && reply.suggestions.length > 0;
  }

  /* ==========================================================
     Validation
     ========================================================== */

  /** Returns an array of invalid field names. */
  function findInvalidFields() {
    return Object.entries(VALIDATION_RULES)
      .filter(([field, rule]) => !rule.isValid(dom.form.elements[field].value))
      .map(([field]) => field);
  }

  function validateForm() {
    const invalidFields = findInvalidFields();

    Object.keys(VALIDATION_RULES).forEach((field) => {
      setFieldError(field, invalidFields.includes(field));
    });

    return invalidFields.length === 0;
  }

  /* ==========================================================
     Event wiring
     ========================================================== */

  function initDateMinLimit() {
    dom.dateInput.min = todayISO();
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (!validateForm()) return;

    const payload = buildPayload(readFormValues());
    setSending(true);

    try {
      const reply = await sendBooking(payload);

      if (reply && (reply.available === false || hasSuggestedSlots(reply))) {
        showUnavailable(reply);
      } else if (reply && reply.success === false) {
        showError(reply.message);
      } else {
        showSuccess(payload, reply);
      }
    } catch (error) {
      console.error("Booking submission failed:", error);
      showError();
    } finally {
      setSending(false);
    }
  }

  function handleReset() {
    dom.form.reset();
    showSection("booking");
  }

  function init() {
    initDateMinLimit();

    dom.form.addEventListener("submit", handleSubmit);
    dom.form.addEventListener("input", (event) => clearFieldError(event.target));

    document.getElementById("new-booking-button").addEventListener("click", handleReset);
    document.getElementById("edit-booking-button").addEventListener("click", () => showSection("booking"));
    document.getElementById("retry-button").addEventListener("click", () => showSection("booking"));
  }

  init();
})();
