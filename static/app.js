"use strict";

// -----------------------------------------------------------------------------
// Application state
// -----------------------------------------------------------------------------

const $ = (selector) => document.querySelector(selector);

let status = {};
let current = null;
let mode = "learn";
let busy = false;
let timer = null;
let tab = "learn";
let searchTimer;
function el(tag, text, cls) {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}
function notice(text, error = false) {
  $("#notice").hidden = !text;
  $("#notice").textContent = text;
  $("#notice").className = error ? "error" : "";
}
async function api(path, data) {
  const options =
    data === undefined
      ? {}
      : {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-FlashCard": "1" },
          body: JSON.stringify(data),
        };
  const r = await fetch("/api/" + path, options);
  const result = await r.json();
  if (!r.ok) throw Error(result.error || "Unable to save. Please try again.");
  return result;
}
async function run(fn) {
  if (busy) return;
  busy = true;
  document.querySelectorAll("button").forEach((b) => (b.disabled = true));
  try {
    await fn();
  } catch (e) {
    notice(e.message, true);
  } finally {
    busy = false;
    document.querySelectorAll("button").forEach((b) => (b.disabled = false));
    $("#undo").disabled = !status.undo;
  }
}
function update(s) {
  status = s;
  $("#metric-new").textContent = s.new;
  $("#metric-learned").textContent = s.learned;
  $("#metric-due").textContent = s.due;
  $("#metric-attempts").textContent = s.revision_attempts;
  $("#library-count").textContent = s.learned;
  $("#count").max = s.new;
  $("#available-note").textContent =
    `${s.new} words available · Progress saves automatically`;
  $("#learning-count").textContent =
    `Initial learning attempts: ${s.learning_attempts}. Revision attempts: ${s.revision_attempts}.`;
  $("#start-panel").hidden = !!s.batch;
  $("#resume-panel").hidden = !s.batch;
  if (s.batch)
    $("#resume-title").textContent =
      `${s.batch.ready} of ${s.batch.size} words ready.`;
  $("#undo").disabled = !s.undo;
}
async function refresh() {
  update(await api("status"));
}
function clearTimer() {
  if (timer) clearInterval(timer);
  timer = null;
}
function selectTab(which) {
  tab = which;
  for (const x of ["learn", "library"]) {
    const b = $("#tab-" + x);
    b.classList.toggle("selected", x === which);
    if (x === which) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  }
}
// -----------------------------------------------------------------------------
// Navigation and progress
// -----------------------------------------------------------------------------

function overview(which) {
  clearTimer();
  current = null;
  selectTab(which);
  $("#study").hidden = true;
  document.body.classList.remove("studying");
  $("#learn-view").hidden = which !== "learn";
  $("#library-view").hidden = which !== "library";
}
function progress() {
  if (mode === "learn") {
    const b = status.batch;
    $("#progress-text").textContent = b
      ? `${b.ready} of ${b.size} words ready for revision`
      : "Batch complete";
    $("#streak-text").textContent = current
      ? isTeaching()
        ? "First encounter · recalls start next time"
        : `${current.streak} / 3 consecutive recalls`
      : "";
    $("#progress-bar").style.width = b
      ? `${(100 * b.ready) / b.size}%`
      : "100%";
  } else {
    $("#progress-text").textContent = `${status.due} reviews due now`;
    $("#streak-text").textContent = current?.due
      ? `Due ${new Date(current.due * 1000).toLocaleString()}`
      : "Personal schedule · FSRS";
    if (mode === "review-all" && current?.review_queue) {
      const q = current.review_queue;
      $("#progress-text").textContent =
        `Review all · ${q.completed} of ${q.total} completed`;
    }
    $("#progress-bar").style.width = "100%";
  }
}
function highlightWords(card, content) {
  let plural = "";
  if (/^[a-z]+$/i.test(card.word)) {
    plural = /[^aeiou]y$/i.test(card.word)
      ? card.word.slice(0, -1) + "ies"
      : /(s|x|z|ch|sh)$/i.test(card.word)
        ? card.word + "es"
        : card.word + "s";
  }
  return [
    card.word,
    plural,
    ...Object.values(content.forms || {}),
    ...(content.inflections || []),
  ];
}
function highlight(text, words) {
  const p = el("p", null, "example");
  const escaped = [...new Set(words.filter(Boolean))]
    .sort((a, b) => b.length - a.length)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!escaped.length) {
    p.textContent = text;
    return p;
  }
  const re = new RegExp("\\b(" + escaped.join("|") + ")\\b", "gi");
  let pos = 0;
  for (const match of text.matchAll(re)) {
    p.append(
      document.createTextNode(text.slice(pos, match.index)),
      el("strong", match[0]),
    );
    pos = match.index + match[0].length;
  }
  p.append(document.createTextNode(text.slice(pos)));
  return p;
}
function hasHighlightableExample(text, card, content) {
  return !!highlight(text, highlightWords(card, content)).querySelector(
    "strong",
  );
}
function isTeaching() {
  return current?.presentation === "teach";
}
function representative(content) {
  const senses = content.meanings || [];
  const primary = senses.find((s) => s?.text?.trim()) || null;
  const example =
    primary?.example?.trim() ||
    senses.find((s) => s?.example?.trim())?.example?.trim() ||
    "";
  return { meaning: primary?.text?.trim() || "", example };
}
// -----------------------------------------------------------------------------
// Card rendering
// -----------------------------------------------------------------------------

function setHint(visible) {
  const available = !!$("#hint-context").textContent;
  visible = visible && available;
  $("#hint-context").hidden = !visible;
  $("#hint-toggle").setAttribute("aria-expanded", String(visible));
  $("#hint-toggle").textContent = visible
    ? "Hide contextual hint"
    : "Show contextual hint";
  $("#card").scrollTop = 0;
}

function renderForms(forms) {
  $("#forms").replaceChildren();

  for (const [name, value] of Object.entries(forms || {})) {
    const item = el("div", null, "form-item");
    item.append(el("span", name), el("strong", value));
    $("#forms").append(item);
  }
}

function renderMeanings(meanings, words) {
  $("#meanings").replaceChildren();

  meanings.forEach((sense, index) => {
    const item = el("section", null, "sense");
    const meaning = el("p", null, "meaning");
    meaning.append(
      el("span", `${index + 1}.`, "sense-number"),
      document.createTextNode(sense.text),
    );
    item.append(meaning);

    if (sense.example) {
      item.append(highlight(sense.example, words));
    }

    $("#meanings").append(item);
  });
}
function renderCard(data) {
  clearTimer();
  current = data;
  mode = data.mode;
  selectTab(mode === "learn" ? "learn" : "library");
  update(data.status);
  $("#study").hidden = false;
  document.body.classList.add("studying");
  $("#learn-view").hidden = true;
  $("#library-view").hidden = true;
  $("#study-content").hidden = false;
  $("#intermission").hidden = true;
  $("#study-mode").textContent = isTeaching()
    ? "INITIAL TEACHING"
    : mode === "learn"
      ? "LEARNING RECALL"
      : "REVISION";
  const c = data.card,
    content = c.content,
    words = highlightWords(c, content),
    sample = representative(content);
  $("#word").textContent = c.word;
  $("#back-word").textContent = c.word;
  $("#card-type").textContent = c.type;
  $("#pronunciation").textContent = c.pronunciation;
  renderForms(content.forms);
  $("#plain-meaning").textContent = sample.meaning;
  $("#plain-meaning-section").hidden = !sample.meaning;
  $("#teaching-context").replaceChildren();
  $("#hint-context").replaceChildren();
  if (sample.example) {
    $("#teaching-context").append(highlight(sample.example, words));
    $("#hint-context").append(highlight(sample.example, words));
  }
  $("#teaching-context-section").hidden = !sample.example;
  $("#hint-toggle").hidden = !sample.example;
  setHint(false);
  $("#teaching-content").hidden = !isTeaching();
  $("#recall-content").hidden = isTeaching();
  renderMeanings(content.meanings, words);
  $("#synonyms").textContent = content.synonyms.join(" · ") || "No close match";
  $("#antonyms").textContent =
    content.antonyms.join(" · ") || "No direct antonym";
  $("#original-text").replaceChildren();
  $("#original-details").open = false;
  $("#flip").childNodes[0].textContent = isTeaching()
    ? "Continue to full answer "
    : "Reveal answer ";
  setFlipped(false);
  progress();
  document
    .querySelectorAll(".rating small")
    .forEach(
      (n, i) =>
        (n.textContent =
          mode === "learn"
            ? [
                "Repeat sooner · reset streak",
                "Successful recall · repeat later",
                "Successful recall · ready at 3",
              ][i]
            : [
                "Relearn soon",
                "Schedule another review",
                "Longer spacing as memory improves",
              ][i]),
    );
}
function setFlipped(value) {
  $("#front").hidden = value;
  $("#back").hidden = !value;
  $("#flip-controls").hidden = value;
  $("#rating-controls").hidden = !value || isTeaching();
  $("#teaching-controls").hidden = !value || !isTeaching();
  $("#card").classList.toggle("is-back", value);
  $("#card").scrollTop = 0;
}
async function next(id) {
  const data = await api("next", { mode, ...(id ? { card_id: id } : {}) });
  if (data.card) {
    renderCard(data);
    return;
  }
  current = null;
  selectTab(mode === "learn" ? "learn" : "library");
  update(data.status);
  $("#study-mode").textContent =
    mode === "learn" ? "INITIAL LEARNING" : "REVISION";
  $("#study").hidden = false;
  document.body.classList.add("studying");
  $("#learn-view").hidden = true;
  $("#library-view").hidden = true;
  $("#study-content").hidden = true;
  $("#intermission").hidden = false;
  progress();
  const box = $("#intermission");
  box.replaceChildren();
  if (data.wait_seconds) {
    box.append(
      el("h2", "Give the word a little space."),
      el(
        "p",
        "Only one unfinished word remains. Let the answer fade before recalling it again.",
      ),
    );
    const counter = el("strong");
    box.append(counter);
    let remaining = data.wait_seconds;
    counter.textContent = `${remaining}s`;
    clearTimer();
    timer = setInterval(() => {
      remaining--;
      counter.textContent = `${Math.max(0, remaining)}s`;
      if (remaining <= 0) {
        clearTimer();
        run(() => next());
      }
    }, 1000);
  } else {
    box.append(
      el(
        "h2",
        mode === "learn"
          ? "Your batch is ready for revision."
          : mode === "review-all"
            ? "Revision pass complete."
            : "You’re up to date.",
      ),
      el(
        "p",
        mode === "learn"
          ? "Every word passed three consecutive recalls, ending with Easy."
          : mode === "review-all"
            ? "Every word in this pass has been reviewed. Your updated schedules are saved."
            : data.next_due
              ? `Next scheduled review: ${new Date(data.next_due * 1000).toLocaleString()}`
              : "Complete a learning batch to begin revision.",
      ),
    );
    const button = el("button", "Back to overview", "primary");
    button.onclick = () =>
      run(async () => {
        overview(mode === "learn" ? "learn" : "library");
        await refresh();
        if (mode !== "learn") await library();
      });
    box.append(button);
  }
}
// -----------------------------------------------------------------------------
// Library
// -----------------------------------------------------------------------------

async function library() {
  const rows = await api(
    `library?q=${encodeURIComponent($("#search").value)}&filter=${encodeURIComponent($("#filter").value)}`,
  );
  const list = $("#library-list");
  list.replaceChildren();
  if (!rows.length) {
    list.append(
      el(
        "p",
        status.learned
          ? "No words match this filter."
          : "Your completed batches will appear here. Finish your first batch to begin revision.",
        "empty",
      ),
    );
    return;
  }
  for (const r of rows) {
    const row = el("div", null, "library-row");
    const left = el("div");
    left.append(
      el("strong", r.word),
      el("p", `${r.type} · ${r.reviews} revision attempts`),
    );
    const right = el("div", null, "right");
    right.append(
      el(
        "span",
        r.due <= Date.now() / 1000
          ? "Due now"
          : `Due ${new Date(r.due * 1000).toLocaleDateString()}`,
      ),
    );
    const button = el("button", "Revise →", "text-button");
    button.onclick = () =>
      run(async () => {
        mode = "review";
        await next(r.id);
      });
    right.append(button);
    row.append(left, right);
    list.append(row);
  }
}
// -----------------------------------------------------------------------------
// Event bindings
// -----------------------------------------------------------------------------

function bindEvents() {
  $("#start-form").onsubmit = (e) => {
    e.preventDefault();
    run(async () => {
      notice("");
      update(await api("start", { count: Number($("#count").value) }));
      mode = "learn";
      await next();
    });
  };
  $("#resume").onclick = () =>
    run(async () => {
      notice("");
      mode = "learn";
      await next();
    });
  $("#flip").onclick = () =>
    run(async () => {
      await api("flip", { token: current.token });
      setFlipped(true);
    });
  for (const b of document.querySelectorAll("[data-rating]"))
    b.onclick = () =>
      run(async () => {
        const ratedWord = current.card.word;
        const result = await api("rate", {
          token: current.token,
          rating: b.dataset.rating,
        });
        update(result.status);
        notice(
          result.graduated
            ? "Batch complete. All of these words are now ready for revision."
            : result.next_due
              ? `${ratedWord} saved. Next review: ${new Date(result.next_due * 1000).toLocaleString()}`
              : "",
        );
        await next();
      });
  $("#undo").onclick = () =>
    run(async () => {
      const data = await api("undo", {});
      renderCard(data);
      notice("Last rating undone. Recall and rate this word again.");
    });
  $("#exit-study").onclick = () =>
    run(async () => {
      overview(mode === "learn" ? "learn" : "library");
      await refresh();
      if (mode !== "learn") await library();
    });
  $("#tab-learn").onclick = () =>
    run(async () => {
      notice("");
      overview("learn");
      await refresh();
    });
  $("#tab-library").onclick = () =>
    run(async () => {
      notice("");
      overview("library");
      await refresh();
      await library();
    });
  $("#review-all").onclick = () =>
    run(async () => {
      notice("");
      await api("review-all", {});
      mode = "review-all";
      await next();
    });
  $("#review-due").onclick = () =>
    run(async () => {
      mode = "review";
      await next();
    });
  $("#filter").onchange = () => run(library);
  $("#search").oninput = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => run(library), 180);
  };
  $("#original-details").ontoggle = () => {
    if (
      $("#original-details").open &&
      current &&
      !$("#original-text").textContent
    ) {
      const id = current.card.id;
      api("original/" + id)
        .then((rows) => {
          if (!current || current.card.id !== id) return;
          const names = [
            "Number",
            "Type",
            "Word & pronunciation",
            "Meanings",
            "Synonyms",
            "Antonyms",
            "Examples",
          ];
          $("#original-text").textContent = rows
            .map((row) =>
              row.map((cell, i) => `${names[i]}\n${cell}`).join("\n\n"),
            )
            .join("\n\n");
        })
        .catch((e) => notice(e.message, true));
    }
  };
  $("#hint-toggle").onclick = () =>
    setHint($("#hint-toggle").getAttribute("aria-expanded") !== "true");
  $("#continue-learning").onclick = () =>
    run(async () => {
      update((await api("introduced", { token: current.token })).status);
      notice("");
      await next();
    });
  document.addEventListener("keydown", (e) => {
    if (
      e.target.closest("input,select,textarea,button,summary") ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey ||
      e.repeat
    )
      return;
    if (e.code === "Space" && current && !$("#flip-controls").hidden) {
      e.preventDefault();
      $("#flip").click();
    } else if (
      ["1", "2", "3"].includes(e.key) &&
      current &&
      !$("#rating-controls").hidden
    ) {
      e.preventDefault();
      document.querySelectorAll("[data-rating]")[Number(e.key) - 1].click();
    } else if (e.key.toLowerCase() === "u" && !$("#study").hidden) {
      e.preventDefault();
      $("#undo").click();
    }
  });
}

bindEvents();
run(refresh);
