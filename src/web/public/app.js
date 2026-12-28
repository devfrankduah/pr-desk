// Titles, bodies and model replies are other people's text. Everything reaches
// the page through textContent, never as HTML.
const $ = (id) => document.getElementById(id);

// The DOM would print a missing child as the word "null".
const present = (children) => children.filter((child) => child !== null && child !== undefined);

function make(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...present(children));
  return node;
}

async function api(path, body) {
  const response = await fetch(path, body === undefined ? {} : {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? `The desk answered ${response.status}`);
  return data;
}

const mark = (label, tone) => make("span", { className: `mark ${tone}`, textContent: label });
const list = (items) => make("ul", {}, ...items.map((item) => make("li", { textContent: item })));
const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
let current = null;
let repo = "";

function row(pull) {
  const button = make("button", { type: "button" },
    make("b", { textContent: pull.title }),
    make("span", { textContent: `#${pull.number} by ${pull.author}, ${plural(pull.files.length, "file")}` }));
  button.dataset.number = pull.number;
  button.addEventListener("click", () => show(pull));
  return make("li", {}, button);
}

function reviewView(review) {
  return make("section", {},
    make("h3", { textContent: "What it does" }),
    make("p", { textContent: review.summary }),
    make("div", { className: "risk" },
      make("meter", { min: 0, max: 10, low: 4, high: 7, optimum: 0, value: review.risk, ariaLabel: "Risk" }),
      make("span", { textContent: `Risk ${review.risk} of 10` }),
      mark(review.breaking ? "Breaks existing code" : "Not breaking", review.breaking ? "bad" : "good")),
    review.reasons.length ? make("h3", { textContent: "Why" }) : null,
    review.reasons.length ? list(review.reasons) : null,
    review.toTest.length ? make("h3", { textContent: "Test before merging" }) : null,
    review.toTest.length ? list(review.toTest) : null);
}

function show(pull) {
  current = pull.number;
  for (const button of document.querySelectorAll("nav button")) {
    button.setAttribute("aria-current", String(Number(button.dataset.number) === pull.number));
  }
  const slot = make("div", {});
  const act = make("button", { type: "button", className: "act", textContent: pull.savedReview ? "Review again" : "Review this pull request" });
  if (pull.savedReview) slot.append(reviewView(pull.savedReview));
  act.addEventListener("click", async () => {
    act.disabled = true;
    act.textContent = "Reviewing";
    try {
      pull.savedReview = await api(`/api/pulls/${pull.number}/review`, {});
      if (current === pull.number) slot.replaceChildren(reviewView(pull.savedReview));
    } catch (error) {
      slot.replaceChildren(make("p", { textContent: error.message }));
    }
    act.disabled = false;
    act.textContent = "Review again";
  });
  const link = make("a", { href: `https://github.com/${repo}/pull/${Number(pull.number)}`, textContent: `#${pull.number} on GitHub`, target: "_blank", rel: "noreferrer" });
  $("detail").replaceChildren(...present([
    make("h2", { textContent: pull.title }),
    make("p", { className: "quiet" }, link, ` by ${pull.author}, ${pull.additions} added, ${pull.deletions} removed`),
    make("p", {},
      pull.gate ? mark(pull.gate.verdict === "safe" ? "Gate passed" : "Gate blocked", pull.gate.verdict === "safe" ? "good" : "bad") : null,
      pull.gate === null ? mark("Gate not run", "known") : null,
      pull.draft ? mark("Draft", "known") : null,
      pull.fork ? mark("Outside contributor", "known") : null),
    pull.gate?.problem ? make("p", { textContent: pull.gate.problem }) : null,
    make("h3", { textContent: "Why it sits here" }),
    list(pull.reasons.length ? pull.reasons : ["Nothing holds it back"]),
    make("h3", { textContent: "Files" }),
    make("ul", { className: "files" }, ...pull.files.slice(0, 14).map(({ path }) => make("li", { textContent: path }))),
    slot,
    act,
  ]));
  $("detail").scrollTop = 0;
  $("detail").focus({ preventScroll: true });
}

$("ask").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.target.querySelector("button");
  button.disabled = true;
  $("answer").textContent = "Looking through the queue";
  try {
    const { answer, steps } = await api("/api/ask", { question: $("question").value });
    $("answer").textContent = answer;
    if (steps.length) $("answer").append(make("p", { className: "quiet", textContent: `Checked: ${steps.join(", ")}` }));
  } catch (error) {
    $("answer").textContent = error.message;
  }
  button.disabled = false;
});

try {
  const { takenAt, partial, pulls, hasReport, ...queue } = await api("/api/queue");
  repo = queue.repo;
  $("status").textContent = `${repo}, ${partial ? "the newest " : ""}${plural(pulls.length, "open pull request")}, as of ${takenAt}`;
  $("report").hidden = !hasReport;
  $("ready").replaceChildren(...pulls.filter(({ place }) => place === "ready").map(row));
  $("hold").replaceChildren(...pulls.filter(({ place }) => place === "hold").map(row));
} catch (error) {
  $("status").textContent = error.message;
}
