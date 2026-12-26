const inquiry = document.querySelector("#inquiry");
const topic = document.querySelector("#topic");
const message = document.querySelector("#message");
const draft = document.querySelector("#compose");
const viewer = document.querySelector("#viewer");
const suggestions = {
  availability: "What are you hoping to do, and when?",
  group: "Include the setting, group size and dates you’re considering. Leave out participants’ personal details.",
  lesson: "Tell Kom what you’d like to learn and when you’re free.",
  portfolio: "Is there a particular type of work you’d like to see?"
};

function updateDraft() {
  const link = document.querySelector('[data-topic="' + topic.value + '"]');
  const text = message.value.trim();
  const body = ["Hi Kom,", text || suggestionsForEmail[topic.value]].join("\r\n\r\n");
  document.querySelector("#prompt").textContent = suggestions[topic.value];
  draft.href = link.href + "&body=" + encodeURIComponent(body);
}

const suggestionsForEmail = {
  availability: "I’d like to ask about your availability.",
  group: "I’m interested in an art class or club for my group.",
  lesson: "I’d like to ask about private art lessons.",
  portfolio: "Could you share a few examples of your artwork?"
};

if (typeof inquiry.showModal === "function") {
  for (const link of document.querySelectorAll("[data-topic]")) {
    link.addEventListener("click", event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      topic.value = link.dataset.topic;
      updateDraft();
      inquiry.showModal();
      topic.focus();
    });
  }
  topic.addEventListener("change", updateDraft);
  message.addEventListener("input", updateDraft);

  let entries = [];
  let current = 0;
  function display(index) {
    current = (index + entries.length) % entries.length;
    const link = entries[current];
    const image = viewer.querySelector("img");
    image.src = link.href;
    image.alt = link.querySelector("img").alt;
    viewer.querySelector("figcaption").textContent = link.querySelector("figcaption").textContent;
    viewer.querySelector(".step").hidden = entries.length < 2;
  }
  viewer.querySelector("#previous").addEventListener("click", () => display(current - 1));
  viewer.querySelector("#next").addEventListener("click", () => display(current + 1));
  viewer.addEventListener("keydown", event => {
    if (event.key === "ArrowLeft") display(current - 1);
    if (event.key === "ArrowRight") display(current + 1);
  });
  viewer.addEventListener("close", () => viewer.querySelector("img").removeAttribute("src"));
  for (const link of document.querySelectorAll(".gallery a")) {
    link.addEventListener("click", event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      entries = [...link.closest(".gallery").querySelectorAll("a")];
      display(entries.indexOf(link));
      viewer.showModal();
    });
  }

  for (const dialog of [viewer, inquiry]) {
    dialog.querySelector(".close").addEventListener("click", () => dialog.close());
    dialog.addEventListener("click", event => {
      if (event.target !== dialog) return;
      const box = dialog.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right ||
          event.clientY < box.top || event.clientY > box.bottom) dialog.close();
    });
  }
}

const copy = document.querySelector(".copy");
if (navigator.clipboard?.writeText) {
  copy.hidden = false;
  copy.addEventListener("click", async () => {
    const address = document.querySelector("#email");
    const status = document.querySelector(".status");
    try {
      await navigator.clipboard.writeText(address.textContent);
      status.textContent = "Email address copied.";
    } catch {
      window.getSelection()?.selectAllChildren(address);
      status.textContent = "Use your device’s Copy command on the selected address.";
    }
  });
}

// Count only the canonical public page. Keep fragments, search terms and messages on this device.
if (location.origin === "https://powellsartforhumans.net" && location.pathname === "/" &&
    navigator.doNotTrack !== "1" && !navigator.globalPrivacyControl) {
  fetch("https://analytics.powellsartforhumans.net/api/send", {
    method: "POST",
    credentials: "omit",
    referrerPolicy: "no-referrer",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      type: "event",
      payload: {
        website: "bfe3cbfa-2fdd-4478-9b66-a11f8d5bcc5b",
        hostname: location.hostname,
        title: document.title,
        url: "/"
      }
    })
  }).catch(() => {});
}
