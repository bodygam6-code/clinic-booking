/**
 * Clinic booking page.
 *
 * Flow:
 *   1. Patient picks a booking day (Saturday or Tuesday) and fills the form.
 *   2. Payload is sent as JSON to the n8n webhook.
 *   3. The workflow reply decides what the patient sees:
 *        - success: true        → confirmation with turn + expected time
 *        - reason "day_full"    → full-day screen with alternative days
 *        - reason "duplicate"   → existing booking with its turn
 *        - reason "validation"  → the workflow's validation message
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

  /** The clinic works on Tuesday (2) and Saturday (6) only. */
  const BOOKING_DAYS = [2, 6];
  const MAX_DAYS_AHEAD = 30;

  const ARABIC_DAY_NAMES = [
    "الأحد", "الإثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت",
  ];

  const ARABIC_MONTH_NAMES = [
    "يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو",
    "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر",
  ];

  const VALIDATION_RULES = {
    name: {
      isValid: (value) => value.length >= 3,
    },
    phone: {
      isValid: (value) => /^01[0125][0-9]{8}$/.test(value),
    },
    date: {
      isValid: (value) => isBookableDate(value),
    },
    age: {
      isValid: (value) => value !== "" && Number(value) >= 0 && Number(value) <= 120,
    },
    gender: {
      isValid: () => getSelectedGender() !== null,
    },
    address: {
      isValid: (value) => value.length >= 3,
    },
    service: {
      isValid: (value) => value.length >= 2,
    },
    email: {
      // Optional: valid only when filled, empty is fine.
      isValid: (value) => value === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value),
    },
  };

  const SUBMIT_BUTTON_LABEL = "✅ تأكيد الحجز";
  const SENDING_BUTTON_LABEL = "جاري إرسال الحجز...";
  const FALLBACK_DAY_FULL_MESSAGE = "اليوم المطلوب اكتمل، اختار يوم تاني.";
  const FALLBACK_DUPLICATE_MESSAGE = "عندك حجز بالفعل في العيادة.";
  const FALLBACK_ERROR_MESSAGE =
    "اتأكد من اتصالك بالإنترنت وحاول تاني، أو تواصل مع العيادة مباشرة.";

  /* ==========================================================
     DOM references
     ========================================================== */

  const dom = {
    form: document.getElementById("booking-form"),
    submitButton: document.getElementById("submit-button"),
    dateInput: document.getElementById("date"),
    datePicker: document.getElementById("day-picker"),

    sections: {
      booking: document.getElementById("booking-section"),
      success: document.getElementById("success-screen"),
      dayFull: document.getElementById("day-full-screen"),
      duplicate: document.getElementById("duplicate-screen"),
      error: document.getElementById("error-screen"),
    },

    successDetails: document.getElementById("success-details"),
    successSummary: document.getElementById("success-summary"),
    successTurn: document.getElementById("success-turn"),
    successExpectedTime: document.getElementById("success-expected-time"),
    successHint: document.getElementById("success-hint"),

    dayFullDetails: document.getElementById("day-full-details"),
    availableDaysBox: document.getElementById("available-days-box"),
    availableDaysList: document.getElementById("available-days-list"),

    duplicateDetails: document.getElementById("duplicate-details"),
    duplicateSummary: document.getElementById("duplicate-summary"),
    duplicateTurn: document.getElementById("duplicate-turn"),
    duplicateBookingId: document.getElementById("duplicate-booking-id"),

    errorDetails: document.getElementById("error-details"),
  };

  /* ==========================================================
     Date helpers
     ========================================================== */

  /** Formats a Date as "YYYY-MM-DD" in local time. */
  function toLocalISO(date) {
    const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
    return local.toISOString().split("T")[0];
  }

  function todayISO() {
    return toLocalISO(new Date());
  }

  /** Returns the ISO date N days from today. */
  function daysFromTodayISO(days) {
    const date = new Date();
    date.setDate(date.getDate() + days);
    return toLocalISO(date);
  }

  /** Parses "YYYY-MM-DD" as a local date (avoids the UTC day shift). */
  function parseISODate(value) {
    const [year, month, day] = value.split("-").map(Number);
    return new Date(year, month - 1, day);
  }

  function arabicDayName(isoDate) {
    return ARABIC_DAY_NAMES[parseISODate(isoDate).getDay()];
  }

  /** The clinic opens on Saturday and Tuesday only, within 30 days. */
  function isBookableDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    if (value < todayISO() || value > daysFromTodayISO(MAX_DAYS_AHEAD)) return false;
    return BOOKING_DAYS.includes(parseISODate(value).getDay());
  }

  /** Short label for a day card, e.g. "12 ديسمبر". */
  function formatDayMonth(isoDate) {
    const date = parseISODate(isoDate);
    return `${date.getDate()} ${ARABIC_MONTH_NAMES[date.getMonth()]}`;
  }

  /** Every bookable day (Saturday / Tuesday) in the next 30 days. */
  function getBookableDays() {
    const days = [];
    const today = new Date();

    for (let offset = 0; offset <= MAX_DAYS_AHEAD; offset += 1) {
      const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset);
      if (!BOOKING_DAYS.includes(date.getDay())) continue;

      days.push({
        date: toLocalISO(date),
        dayName: ARABIC_DAY_NAMES[date.getDay()],
      });
    }

    return days;
  }

  /* ==========================================================
     Form values
     ========================================================== */

  function getSelectedGender() {
    const checked = dom.form.querySelector('input[name="gender"]:checked');
    return checked ? checked.value : null;
  }

  function readFormValues() {
    return {
      name: dom.form.name.value.trim(),
      phone: dom.form.phone.value.trim(),
      date: dom.form.date.value,
      age: dom.form.age.value,
      gender: getSelectedGender(),
      address: dom.form.address.value.trim(),
      service: dom.form.service.value.trim(),
      email: dom.form.email.value.trim(),
    };
  }

  /** Builds the JSON payload sent to n8n. */
  function buildPayload(values) {
    return {
      ...values,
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

  /** True for bodies the workflow sends on purpose (success, day full, duplicate). */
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
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    const reply = await parseJsonOrNull(response);

    // A "day full" or "validation" reply may come with a 4xx status,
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

    if (fieldName === "date") {
      dom.datePicker.classList.toggle("day-picker--invalid", hasError);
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

  /* ==========================================================
     Booking day picker
     ========================================================== */

  /** Renders a card for every bookable day, plus an extra suggested day. */
  function renderDayPicker(extraDate) {
    const days = getBookableDays();

    // Keep a workflow-suggested day even if it falls outside the window.
    if (extraDate && !days.some((day) => day.date === extraDate)) {
      days.push({ date: extraDate, dayName: arabicDayName(extraDate) });
      days.sort((a, b) => a.date.localeCompare(b.date));
    }

    dom.datePicker.replaceChildren();
    days.forEach((day) => dom.datePicker.appendChild(createDayCard(day)));

    dom.datePicker.hidden = days.length === 0;
    updateDaySelection();
  }

  /** Builds one selectable day card. */
  function createDayCard(day) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "day-card";
    card.dataset.date = day.date;
    card.setAttribute("role", "radio");
    card.setAttribute("aria-checked", "false");

    const name = document.createElement("span");
    name.className = "day-card__name";
    name.textContent = day.dayName;

    const date = document.createElement("span");
    date.className = "day-card__date";
    date.textContent = formatDayMonth(day.date);

    card.append(name, date);
    return card;
  }

  /** Stores the chosen day, refreshes the cards, and clears any error. */
  function selectDay(dateISO) {
    dom.dateInput.value = dateISO || "";
    updateDaySelection();
    setFieldError("date", false);
  }

  function updateDaySelection() {
    const selected = dom.dateInput.value;

    dom.datePicker.querySelectorAll(".day-card").forEach((card) => {
      const isSelected = card.dataset.date === selected;
      card.classList.toggle("day-card--selected", isSelected);
      card.setAttribute("aria-checked", String(isSelected));
    });
  }

  /** Shows the confirmation screen, highlighting the turn and expected time. */
  function showSuccess(payload, reply) {
    dom.successDetails.textContent = reply?.message
      ? reply.message
      : `يا هلا ${payload.name} 👋 هنتواصل معاك على ${payload.phone} ` +
        `لتأكيد حجزك يوم ${payload.date}.`;

    setSummaryItem(dom.successTurn, reply?.turn ?? reply?.booking?.turn);
    setSummaryItem(dom.successExpectedTime, reply?.expectedTime ?? reply?.booking?.expectedTime);

    dom.successSummary.hidden = !hasVisibleItem(dom.successSummary);
    dom.successHint.hidden = dom.successExpectedTime.parentElement.hidden;

    showSection("success");
  }

  /** Shows the existing booking when the workflow flags a duplicate. */
  function showDuplicate(reply) {
    dom.duplicateDetails.textContent = reply?.message || FALLBACK_DUPLICATE_MESSAGE;

    setSummaryItem(dom.duplicateTurn, reply?.turn ?? reply?.booking?.turn);
    setSummaryItem(dom.duplicateBookingId, reply?.bookingId ?? reply?.booking?.bookingId);

    dom.duplicateSummary.hidden = !hasVisibleItem(dom.duplicateSummary);

    showSection("duplicate");
  }

  /** Shows the full-day screen with clickable alternative days. */
  function showDayFull(reply) {
    dom.dayFullDetails.textContent = reply?.message || FALLBACK_DAY_FULL_MESSAGE;

    const days = Array.isArray(reply?.availableDays) ? reply.availableDays : [];
    renderAvailableDays(days);

    showSection("dayFull");
  }

  function renderAvailableDays(days) {
    dom.availableDaysList.replaceChildren();

    days
      .map(normalizeDay)
      .filter(Boolean)
      .forEach((day) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "day-btn";
        button.textContent = describeDay(day);
        button.addEventListener("click", () => chooseDay(day.date));
        dom.availableDaysList.appendChild(button);
      });

    dom.availableDaysBox.hidden = dom.availableDaysList.childElementCount === 0;
  }

  /** Accepts the day as an object or a bare "YYYY-MM-DD" string. */
  function normalizeDay(day) {
    if (typeof day === "string" && day !== "") return { date: day };
    if (!day || typeof day !== "object") return null;

    const date = day.date || day.value || day.iso;
    return date ? { ...day, date } : null;
  }

  /** Builds a label like "السبت 2026-12-12 — فاضل 12 دور". */
  function describeDay(day) {
    const dayName = day.day || day.dayName || arabicDayName(day.date);
    const dateLabel = `${dayName} ${day.date}`;
    const remaining = day.remaining ?? day.remainingSlots ?? day.slotsLeft ?? day.availableSlots;

    return remaining === undefined || remaining === null
      ? dateLabel
      : `${dateLabel} — فاضل ${remaining} دور`;
  }

  /** Applies a suggested day and returns the patient to the form. */
  function chooseDay(dateISO) {
    renderDayPicker(dateISO);
    selectDay(dateISO);
    showSection("booking");
    dom.datePicker.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  function showError(message) {
    dom.errorDetails.textContent = message || FALLBACK_ERROR_MESSAGE;
    showSection("error");
  }

  /** Fills one summary cell and hides it when the value is empty. */
  function setSummaryItem(valueElement, value) {
    const hasValue = value !== undefined && value !== null && String(value).trim() !== "";
    valueElement.textContent = hasValue ? String(value) : "";
    valueElement.parentElement.hidden = !hasValue;
  }

  function hasVisibleItem(container) {
    return Array.from(container.children).some((child) => !child.hidden);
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

  /** Chooses the screen that matches the workflow's reason. */
  function routeReply(reply, payload) {
    if (!reply) {
      showSuccess(payload, null);
      return;
    }

    if (reply.reason === "duplicate") {
      showDuplicate(reply);
      return;
    }

    if (reply.reason === "day_full" || reply.available === false) {
      showDayFull(reply);
      return;
    }

    if (reply.success === false) {
      showError(reply.message);
      return;
    }

    showSuccess(payload, reply);
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (!validateForm()) return;

    const payload = buildPayload(readFormValues());
    setSending(true);

    try {
      const reply = await sendBooking(payload);
      routeReply(reply, payload);
    } catch (error) {
      console.error("Booking submission failed:", error);
      showError();
    } finally {
      setSending(false);
    }
  }

  function handleReset() {
    dom.form.reset();
    // Hidden inputs keep their value on form.reset(), so clear the day explicitly.
    dom.dateInput.value = "";
    Object.keys(VALIDATION_RULES).forEach((field) => setFieldError(field, false));
    renderDayPicker();
    showSection("booking");
  }

  function init() {
    renderDayPicker();

    dom.form.addEventListener("submit", handleSubmit);
    dom.form.addEventListener("input", (event) => clearFieldError(event.target));

    dom.datePicker.addEventListener("click", (event) => {
      const card = event.target.closest(".day-card");
      if (card) selectDay(card.dataset.date);
    });

    document.getElementById("new-booking-button").addEventListener("click", handleReset);
    document.getElementById("duplicate-done-button").addEventListener("click", handleReset);
    document.getElementById("edit-booking-button").addEventListener("click", () => showSection("booking"));
    document.getElementById("retry-button").addEventListener("click", () => showSection("booking"));
  }

  init();
})();
