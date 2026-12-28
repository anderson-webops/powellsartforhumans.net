const inquiry = document.querySelector("#inquiry");
const topic = document.querySelector("#topic");
const status = inquiry.querySelector(".status");
const submit = document.querySelector("#compose");
const viewer = document.querySelector("#viewer");
const suggestions = {
  availability: "What are you hoping to do, and when?",
  group: "Include the setting, group size and dates you’re considering. Leave out participants’ personal details.",
  lesson: "Tell Kom what you’d like to learn and when you’re free.",
  portfolio: "Is there a particular type of work you’d like to see?"
};

function updatePrompt() {
  document.querySelector("#prompt").textContent = suggestions[topic.value] || "";
}

for (const link of document.querySelectorAll("[data-topic]")) {
  link.addEventListener("click", event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    topic.value = link.dataset.topic;
    updatePrompt();
    topic.focus({ preventScroll: true });
  });
}
topic.addEventListener("change", updatePrompt);
inquiry.addEventListener("input", () => { status.textContent = ""; });
inquiry.addEventListener("submit", async event => {
  event.preventDefault();
  if (submit.disabled) return;
  const body = new URLSearchParams(new FormData(inquiry));
  const controls = Array.from(inquiry.elements);
  for (const field of controls) field.disabled = true;
  status.textContent = "Sending…";
  try {
    const response = await fetch(inquiry.action, {
      method: "POST", credentials: "omit", headers: { Accept: "application/json" }, body
    });
    const result = await response.json();
    if (!result.message) throw new Error();
    status.textContent = result.message;
    if (response.ok) {
      inquiry.reset();
      updatePrompt();
    }
  } catch {
    status.textContent = "Couldn’t confirm delivery. Please try again later or contact @komscreations on Instagram.";
  } finally {
    for (const field of controls) field.disabled = false;
  }
});

if (typeof viewer.showModal === "function") {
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

  for (const dialog of [viewer]) {
    dialog.querySelector(".close").addEventListener("click", () => dialog.close());
    dialog.addEventListener("click", event => {
      if (event.target !== dialog) return;
      const box = dialog.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right ||
          event.clientY < box.top || event.clientY > box.bottom) dialog.close();
    });
  }
}

// Count only the canonical public page. Exclude fragments, search terms and messages from analytics.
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
