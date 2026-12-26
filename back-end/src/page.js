const subjects = {
  general: "A question for Kom Powell",
  availability: "Art class availability",
  group: "Group classes and art clubs",
  lesson: "Private art lessons",
  portfolio: "Portfolio request"
};

function escape(value) {
  return value.replace(/[&<>"']/g, ch => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[ch]);
}

function figure(work) {
  const { title, medium, alt, width, height, id } = work;
  const caption = escape(title) + (medium ? " · " + escape(medium) : "");
  return '<a href="/media/' + id + '/full"><figure>' +
    '<img loading="lazy" decoding="async" width="' + width + '" height="' + height + '" src="/media/' + id +
    '/thumb" alt="' + escape(alt) + '"><figcaption>' + caption + "</figcaption></figure></a>";
}

function gallery(works, club, query) {
  const entries = works.filter(work => work.collection === (club ? "club" : "art"));
  if (!entries.length) return "";
  const anchor = club ? "orem" : "artwork";
  const label = club ? "Orem Rehab art club" : "Kom’s artwork";
  const pages = Math.ceil(entries.length / 6);
  const page = Math.min(pages, Math.max(1, Number.parseInt(query[anchor], 10) || 1));
  const start = (page - 1) * 6;
  function pageLink(number, text) {
    const search = new URLSearchParams();
    for (const field of ["artwork", "orem"]) {
      const target = field === anchor ? number : Number.parseInt(query[field], 10);
      if (target > 1 && target <= 100) search.set(field, String(target));
    }
    return '<a href="/' + (search.size ? "?" + escape(search.toString()) : "") + "#" + anchor + '">' + text + "</a>";
  }
  return '<div class="' + (club ? "wrap " : "") + 'collection">' +
    (club ? '<h3 id="orem">Orem Rehab art club</h3>' : "") +
    '<div class="gallery">' + entries.slice(start, start + 6).map(figure).join("") + "</div>" +
    (pages > 1 ? '<nav class="pages" aria-label="' + label + ' pages">' +
      (page > 1 ? pageLink(page - 1, "← Previous") : "") + "<span>" + page + " of " + pages + "</span>" +
      (page < pages ? pageLink(page + 1, "Next →") : "") + "</nav>" : "") + "</div>";
}

export function renderHome(template, contact, works, query = {}) {
  const { email, relay } = contact;
  if (!/^[a-zA-Z0-9._+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(email) || typeof relay !== "string") {
    throw new Error("Check the public email and relay in site.json");
  }
  const values = {
    email: escape(email),
    contactText: relay ? escape(relay) + " will forward your email to Kom." : "Email me to ask about availability or share an idea.",
    artGallery: gallery(works, false, query),
    clubGallery: gallery(works, true, query),
    portfolioText: works.some(work => work.collection === "art") ? "Ask about my artwork" : "Request examples of my artwork"
  };
  for (const [key, subject] of Object.entries(subjects)) {
    values[key] = "mailto:" + email + "?subject=" + encodeURIComponent("Powell’s Art for Humans — " + subject);
  }
  return template.replace(/\{\{(\w+)\}\}/g, (_, key) => {
    if (!Object.hasOwn(values, key)) throw new Error("Unknown home field " + key);
    return values[key];
  });
}
