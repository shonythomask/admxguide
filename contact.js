/* Contact form: sends the message to the form service in the background and shows a confirmation.
   Without JavaScript the form still works - the browser posts it normally. */
"use strict";

(function () {
  const form = document.getElementById("contact-form");
  if (!form) return;
  const button = form.querySelector("button[type=submit]");
  const error = document.getElementById("form-error");
  const success = document.getElementById("success-msg");

  function showSuccess() {
    form.reset();
    document.getElementById("form-wrap").hidden = true;
    success.hidden = false;
    success.scrollIntoView({ block: "center" });
  }

  function showError(text) {
    // keep the fixed fallback sentence (with the optional e-mail link) and put the reason in front of it
    let reason = error.querySelector(".reason");
    if (!reason) {
      reason = document.createElement("span");
      reason.className = "reason";
      error.prepend(reason, " ");
    }
    reason.textContent = text;
    error.hidden = false;
  }

  form.addEventListener("submit", async function (e) {
    e.preventDefault();
    error.hidden = true;

    // honeypot: real visitors never see or fill this field, so pretend success to bots and send nothing
    if (form.elements._gotcha && form.elements._gotcha.value) {
      showSuccess();
      return;
    }

    button.disabled = true;
    const label = button.textContent;
    button.textContent = "Sending…";
    try {
      const res = await fetch(form.action, {
        method: "POST",
        body: new FormData(form),
        headers: { Accept: "application/json" },
      });
      if (res.ok) {
        showSuccess();
      } else {
        let reason = "";
        try {
          const data = await res.json();
          if (data && Array.isArray(data.errors)) reason = data.errors.map(x => x.message).join(" ");
        } catch (ignore) { /* not JSON */ }
        showError(reason || "The message could not be sent.");
      }
    } catch (err) {
      showError("Network problem – please check your connection and try again.");
    } finally {
      button.disabled = false;
      button.textContent = label;
    }
  });
})();
