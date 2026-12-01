// @vitest-environment jsdom
// Name search and filters with a view transition whose update callback runs later, as in browsers.
// Events are dispatched without act(), so each check sees the DOM exactly as the event left it.
// jsdom has no layout, input method editor or rendering of transitions: the composition test only
// proves that React never writes to the input while the events arrive, not what an IME does.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { createHash, webcrypto } from "node:crypto";
import { DataProvider, demoDataset } from "./data/context";
import { createPublicationScoring } from "./core/publication-scores";
import type { Dataset, Publication } from "./core/publication";
import { changeStateLabel } from "./core/copy";
import { fakeApi } from "./test/fake-api";
import App from "./App";

const former = demoDataset.members.find((m) => m.status !== "active")!;
// Enough former members to cross the motion row limit (100).
const crowded: Dataset = {
  ...demoDataset,
  members: [
    ...demoDataset.members,
    ...Array.from({ length: 120 }, (_, i) => ({
      ...former,
      id: `crowd-${i}`,
      name: `Crowd Member ${i}`,
    })),
  ],
};
// Former members have no committees in the demo data, so its committee select has one option.
const withCommittees: Dataset = {
  ...demoDataset,
  members: demoDataset.members.map((m) =>
    m.status === "active" ? m : { ...m, committees: ["Judiciary"] },
  ),
};
const publish = async (dataset: Dataset) =>
  ({
    id: "pub-1",
    createdAt: "2026-09-07",
    publishedBy: "fixture",
    previousId: null,
    summary: "Fixture",
    dataset,
    digest: createHash("sha256").update(JSON.stringify(dataset)).digest("hex"),
    scoring: await createPublicationScoring(dataset),
  }) as Publication;

/** Update callbacks the fake browser has not run yet. As in browsers, skipping does not drop one. */
let callbacks: (() => void)[];
let skipped: number;
let start: ReturnType<typeof vi.fn>;
let reduced: boolean;
let requests: string[];
const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };

beforeEach(() => {
  callbacks = [];
  skipped = 0;
  reduced = false;
  requests = [];
  localStorage.clear();
  start = vi.fn((update: () => void) => {
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => (finish = resolve));
    callbacks.push(() => {
      update();
      finish();
    });
    return {
      ready: Promise.resolve(),
      updateCallbackDone: finished,
      finished,
      skipTransition: () => void skipped++,
    };
  });
  Object.defineProperty(document, "startViewTransition", {
    configurable: true,
    value: start,
  });
  vi.stubGlobal("CSS", { supports: () => true });
  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: reduced && media.includes("prefers-reduced-motion"),
    media,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal("crypto", webcrypto);
});
afterEach(async () => {
  await runCallbacks();
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, "startViewTransition");
  document.documentElement.classList.remove("motion-filter-transition");
});

async function show(path: string, dataset: Dataset = demoDataset) {
  window.history.replaceState(null, "", path);
  const api = fakeApi([await publish(dataset)]);
  vi.stubGlobal("fetch", (input: string | URL | Request) => {
    requests.push(input instanceof Request ? input.url : String(input));
    return api(input);
  });
  render(
    <DataProvider>
      <App />
    </DataProvider>,
  );
  await waitFor(() =>
    expect(document.querySelector("input[type=search]")).toBeTruthy(),
  );
  await act(async () => {});
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
}
/** Let the browser reach the update callbacks of every started transition. */
async function runCallbacks() {
  callbacks.splice(0).forEach((run) => run());
  await new Promise((resolve) => setTimeout(resolve));
}

const input = () =>
  document.querySelector<HTMLInputElement>("input[type=search]")!;
/** Set a value as the user does, behind React's back, then fire `event`. */
function edit(
  el: HTMLInputElement | HTMLSelectElement,
  value: string,
  event: Event,
  caret?: number,
) {
  const prototype =
    el instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(el, value);
  if (caret !== undefined)
    (el as HTMLInputElement).setSelectionRange(caret, caret);
  el.dispatchEvent(event);
}
/** Type at the caret of whatever the input holds now, one input event per character. */
function type(text: string) {
  for (const data of text) {
    const el = input();
    const from = el.selectionStart!;
    edit(
      el,
      el.value.slice(0, from) + data + el.value.slice(el.selectionEnd!),
      new InputEvent("input", { bubbles: true, inputType: "insertText", data }),
      from + data.length,
    );
  }
}
const choose = (el: HTMLSelectElement, value: string) =>
  edit(el, value, new Event("change", { bubbles: true }));
const select = (label: string) =>
  screen.getByLabelText(label) as unknown as HTMLSelectElement;
const chamber = () => select("Current chamber");
const party = () => select("Current party");
const state = () => select("State");
const fragment = () =>
  Object.fromEntries(new URLSearchParams(location.hash.slice(1)));
const search = () => Object.fromEntries(new URLSearchParams(location.search));

/** Record the values React writes to the input: a write can move the caret or end a composition. */
function watchWrites(el: HTMLInputElement) {
  const own = Object.getOwnPropertyDescriptor(el, "value")!;
  const writes: string[] = [];
  Object.defineProperty(el, "value", {
    ...own,
    set(value: string) {
      writes.push(value);
      own.set!.call(this, value);
    },
  });
  return writes;
}
function expectPrivate(...values: string[]) {
  expect(search()).not.toHaveProperty("q");
  expect(search()).not.toHaveProperty("state");
  expect(requests.length).toBeGreaterThan(0);
  for (const url of requests)
    for (const value of values)
      expect(decodeURIComponent(url).toLowerCase()).not.toContain(
        value.toLowerCase(),
      );
}

const pages = [
  ["home", "/scorecard/"],
  ["find", "/scorecard/find"],
  ["former", "/scorecard/former"],
];

describe.each(pages)("name input on the %s page", (_page, path) => {
  it("holds each character when its event ends, however late callbacks run", async () => {
    await show(path);
    for (const text of ["V", "Ve", "Vel", "Vela", "Velaz"]) {
      type(text.at(-1)!);
      expect(input().value).toBe(text);
      expect(fragment().q).toBe(text);
    }
    await runCallbacks();
    expect(input().value).toBe("Velaz");
    expect(fragment().q).toBe("Velaz");
    expectPrivate("Velaz");
  });
  it("loses no character typed before the first callback", async () => {
    await show(path);
    type("Velaz");
    await runCallbacks();
    expect(input().value).toBe("Velaz");
    expect(fragment().q).toBe("Velaz");
  });
  it("keeps the caret in place when the middle of the text is edited", async () => {
    await show(`${path}#q=Velz`);
    expect(input().value).toBe("Velz");
    const writes = watchWrites(input());
    input().setSelectionRange(3, 3);
    type("a");
    await runCallbacks();
    expect(input().value).toBe("Velaz");
    expect(input().selectionStart).toBe(4);
    type("s");
    await runCallbacks();
    expect(input().value).toBe("Velasz");
    expect(input().selectionStart).toBe(5);
    expect(fragment().q).toBe("Velasz");
    expect(writes).toEqual([]);
  });
  it("never writes to the input during a composition", async () => {
    await show(`${path}#q=Vel`);
    const el = input();
    const writes = watchWrites(el);
    const compose = (name: string, data: string) =>
      el.dispatchEvent(new CompositionEvent(name, { bubbles: true, data }));
    compose("compositionstart", "");
    for (const [data, value] of [
      ["´", "Vel´"],
      ["á", "Velá"],
    ]) {
      compose("compositionupdate", data);
      edit(
        el,
        value,
        new InputEvent("input", {
          bubbles: true,
          inputType: "insertCompositionText",
          data,
          isComposing: true,
        }),
        4,
      );
      expect(el.value).toBe(value);
      expect(el.selectionStart).toBe(4);
    }
    await runCallbacks();
    compose("compositionend", "á");
    expect(input()).toBe(el);
    expect(el.value).toBe("Velá");
    expect(fragment().q).toBe("Velá");
    expect(writes).toEqual([]);
  });
  it("does not start a transition for text", async () => {
    await show(path);
    type("V");
    expect(start).not.toHaveBeenCalled();
  });
  it("keeps a state pick and text typed before its callback", async () => {
    await show(`${path}#q=Vel`);
    const picked = [...state().options].at(-1)!.value;
    const writes = watchWrites(input());
    input().setSelectionRange(1, 1);
    choose(state(), picked);
    expect(start).toHaveBeenCalledOnce();
    type("x");
    expect(input().value).toBe("Vxel");
    type("y");
    const check = () => {
      expect(input().value).toBe("Vxyel");
      expect(input().selectionStart).toBe(3);
      expect(state().value).toBe(picked);
      expect(fragment()).toEqual({ q: "Vxyel", state: picked });
      expect(localStorage.getItem("scorecard.state")).toBe(picked);
    };
    check();
    expect(skipped).toBeGreaterThan(0);
    await runCallbacks();
    check();
    expect(writes).toEqual([]);
    expectPrivate("Vxyel", picked);
  });
});

describe("a filter change still waiting for its callback", () => {
  it("keeps text typed after a reset, and the reset of the other filters", async () => {
    await show("/scorecard/former?chamber=House");
    screen.getByRole("button", { name: "Clear filters" }).click();
    expect(start).toHaveBeenCalledOnce();
    type("Vel");
    expect(input().value).toBe("Vel");
    await runCallbacks();
    expect(input().value).toBe("Vel");
    expect(chamber().value).toBe("");
    expect(search()).toEqual({});
    expect(fragment()).toEqual({ q: "Vel" });
  });
  it("clears text in a reset before any callback, so typing starts from empty", async () => {
    await show("/scorecard/former?chamber=House#q=Vel&state=California");
    screen.getByRole("button", { name: "Clear filters" }).click();
    // React renders a click in the microtask after it, before any later user input.
    await Promise.resolve();
    expect(input().value).toBe("");
    type("Z");
    await runCallbacks();
    expect(input().value).toBe("Z");
    expect(chamber().value).toBe("");
    expect(fragment()).toEqual({ q: "Z" });
    expect(localStorage.getItem("scorecard.state")).toBeNull();
  });
  it("keeps every one of several quick select changes in the page and the address", async () => {
    await show("/scorecard/former");
    choose(chamber(), "House");
    choose(party(), "Democratic");
    choose(select("Sort results"), "name");
    const all = { chamber: "House", party: "Democratic", sort: "name" };
    expect(search()).toEqual(all);
    await runCallbacks();
    expect(chamber().value).toBe("House");
    expect(party().value).toBe("Democratic");
    expect(search()).toEqual(all);
  });
  it("does not bring back a filter after the address moves elsewhere", async () => {
    await show("/scorecard/former");
    choose(chamber(), "House");
    window.history.replaceState(null, "", "/scorecard/former#q=Vel");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await runCallbacks();
    expect(input().value).toBe("Vel");
    expect(chamber().value).toBe("");
    choose(party(), "Democratic");
    await runCallbacks();
    expect(search()).toEqual({ party: "Democratic" });
    expect(fragment()).toEqual({ q: "Vel" });
  });
  it("shows a lone select change at once and updates only the rows inside its transition", async () => {
    await show("/scorecard/former");
    const before = rowNames();
    choose(chamber(), "House");
    expect(start).toHaveBeenCalledOnce();
    expect(chamber().value).toBe("House");
    expect(rowNames()).toEqual(before);
    await runCallbacks();
    expect(chamber().value).toBe("House");
    expect(rowNames()).not.toEqual(before);
    expect(search()).toEqual({ chamber: "House" });
  });
});

/** Click, then let React render the click, as a browser does before the next user input. */
async function click(el: HTMLElement) {
  el.click();
  await Promise.resolve();
}
/** Pick an option as a browser does: choosing the value already shown fires no change event. */
function pick(el: HTMLSelectElement, value: string) {
  if (el.value === value) return;
  choose(el, value);
  // Soft, so a failure also shows which later change was lost.
  expect.soft(el.value).toBe(value);
}
/** Press the down arrow on a closed select: the next option after the one shown. */
function forward(el: HTMLSelectElement) {
  pick(el, el.options[el.selectedIndex + 1].value);
}
const rowNames = () =>
  [...document.querySelectorAll(".directory-results .member-name strong")].map(
    (el) => el.textContent,
  );
const chips = () => [
  ...document.querySelectorAll<HTMLAnchorElement>(".count-link"),
];
const current = (els: Element[]) =>
  els.filter((el) => el.getAttribute("aria-current") === "true");
/** Run `check` now and again after every late callback. */
async function nowAndLater(check: () => void) {
  check();
  await runCallbacks();
  check();
}

describe.each([pages[0], pages[2]])(
  "count chips on the %s page",
  (_p, path) => {
    const expectNoGroup = () => {
      expect(current(chips())).toEqual([]);
      expect(document.querySelector(".filter-chip")).toBeNull();
      expect(search()).toEqual({});
    };
    it("clears the group on a second click before the callback", async () => {
      await show(path);
      await click(chips()[0]);
      expect(current(chips())).toEqual([chips()[0]]);
      expect(search()).toEqual({ group: "reformer" });
      await click(chips()[0]);
      await nowAndLater(expectNoGroup);
    });
    it("clears the group on a second click before React renders the first", async () => {
      await show(path);
      chips()[0].click();
      chips()[0].click();
      await Promise.resolve();
      await nowAndLater(expectNoGroup);
    });
    it("clears the group chosen in the address after two more clicks on another chip", async () => {
      await show(`${path}?group=reformer#browse=all`);
      await click(chips()[2]);
      expect(current(chips())).toEqual([chips()[2]]);
      await click(chips()[2]);
      await nowAndLater(expectNoGroup);
    });
    it("offers the group's clear button at once, and clears the group with it", async () => {
      await show(`${path}#browse=all`);
      await click(chips()[0]);
      await click(screen.getByRole("button", { name: "Clear group filter" }));
      await nowAndLater(expectNoGroup);
    });
  },
);

describe.each([
  ["home", "/scorecard/#browse=all"],
  ["former", "/scorecard/former"],
])("the same select changed twice on the %s page", (_page, path) => {
  it("moves Current chamber forward twice, to Senate", async () => {
    await show(path);
    forward(chamber());
    forward(chamber());
    await nowAndLater(() => {
      expect(chamber().value).toBe("Senate");
      expect(search()).toEqual({ chamber: "Senate" });
    });
  });
  it("returns from House to All chambers", async () => {
    await show(path);
    pick(chamber(), "House");
    pick(chamber(), "");
    await nowAndLater(() => {
      expect(chamber().value).toBe("");
      expect(search()).toEqual({});
    });
  });
  it.each([
    ["Current party", "party"],
    ["Committee / caucus", "membership"],
    ["Sort results", "sort"],
  ])("returns %s to its first option", async (label, key) => {
    await show(path, withCommittees);
    const first = select(label).value;
    forward(select(label));
    expect(search()).toEqual({ [key]: select(label).value });
    pick(select(label), first);
    await nowAndLater(() => {
      expect(select(label).value).toBe(first);
      expect(search()).toEqual({});
    });
  });
  it("keeps the newest value when callbacks run between changes", async () => {
    await show(path);
    pick(chamber(), "House");
    const late = callbacks.splice(0);
    pick(chamber(), "Senate");
    late.forEach((run) => run());
    expect(chamber().value).toBe("Senate");
    pick(chamber(), "");
    await nowAndLater(() => {
      expect(chamber().value).toBe("");
      expect(search()).toEqual({});
    });
  });
});

describe.each(pages)("the state on the %s page", (_page, path) => {
  const expectState = (value: string) => {
    expect(state().value).toBe(value);
    expect(fragment()).toEqual(value ? { state: value } : {});
    expect(localStorage.getItem("scorecard.state")).toBe(value || null);
    expect(search()).toEqual({});
  };
  it("moves the state select forward twice, then back to no state", async () => {
    await show(path);
    const [, , second] = [...state().options].map((o) => o.value);
    forward(state());
    forward(state());
    expectState(second);
    pick(state(), "");
    await nowAndLater(() => expectState(""));
    expectPrivate(second);
  });
});

describe.each(pages.slice(0, 2))("the finder on the %s page", (_page, path) => {
  const grid = () => [
    ...document.querySelectorAll<HTMLAnchorElement>(".state-grid a"),
  ];
  const chosenRows = () =>
    document.querySelector(".finder-chosen strong")?.textContent;
  it("shows a state picked in the grid at once, then a newer pick in the select", async () => {
    await show(path);
    const [, first, second] = [...state().options].map((o) => o.value);
    await click(grid()[1]);
    expect(state().value).toBe(second);
    expect(current(grid())).toEqual([grid()[1]]);
    expect(chosenRows()).toBeUndefined();
    pick(state(), first);
    await nowAndLater(() => {
      expect(state().value).toBe(first);
      expect(current(grid())).toEqual([grid()[0]]);
      expect(fragment()).toEqual({ state: first });
      expect(localStorage.getItem("scorecard.state")).toBe(first);
    });
    expect(chosenRows()).toBe(first);
    expectPrivate(first, second);
  });
  it("clears the state with its change button, then picks the same state again", async () => {
    await show(path);
    const first = state().options[1].value;
    pick(state(), first);
    await runCallbacks();
    await click(screen.getByRole("button", { name: changeStateLabel }));
    expect(state().value).toBe("");
    expect(fragment()).toEqual({});
    expect(localStorage.getItem("scorecard.state")).toBeNull();
    pick(state(), first);
    await nowAndLater(() => {
      expect(state().value).toBe(first);
      expect(fragment()).toEqual({ state: first });
      expect(localStorage.getItem("scorecard.state")).toBe(first);
    });
    expect(chosenRows()).toBe(first);
  });
});

describe("a select change followed by another control", () => {
  it.each([
    ["home", "/scorecard/#browse=all"],
    ["former", "/scorecard/former"],
  ])("keeps the select and toggles a chip on %s", async (_page, path) => {
    await show(path);
    pick(chamber(), "House");
    await click(chips()[0]);
    expect(search()).toEqual({ chamber: "House", group: "reformer" });
    await click(chips()[0]);
    await nowAndLater(() => {
      expect(chamber().value).toBe("House");
      expect(current(chips())).toEqual([]);
      expect(search()).toEqual({ chamber: "House" });
    });
  });
  it.each([
    ["home", "/scorecard/#browse=all"],
    ["former", "/scorecard/former"],
  ])("offers the reset at once and resets on %s", async (_page, path) => {
    await show(path);
    pick(chamber(), "House");
    pick(state(), state().options[1].value);
    await click(screen.getByRole("button", { name: "Clear filters" }));
    await nowAndLater(() => {
      expect(chamber().value).toBe("");
      expect(state().value).toBe("");
      expect(search()).toEqual({});
      expect(fragment()).not.toHaveProperty("state");
      expect(localStorage.getItem("scorecard.state")).toBeNull();
      expect(screen.queryByRole("button", { name: "Clear filters" })).toBe(
        null,
      );
    });
  });
  it("keeps text typed between select, chip and select changes", async () => {
    await show("/scorecard/former");
    const writes = watchWrites(input());
    pick(chamber(), "House");
    type("V");
    await click(chips()[0]);
    type("e");
    pick(chamber(), "Senate");
    await click(chips()[0]);
    type("l");
    forward(select("Sort results"));
    await nowAndLater(() => {
      expect(input().value).toBe("Vel");
      expect(chamber().value).toBe("Senate");
      expect(current(chips())).toEqual([]);
      expect(search()).toEqual({ chamber: "Senate", sort: "name" });
      expect(fragment()).toEqual({ q: "Vel" });
    });
    expect(writes).toEqual([]);
    expectPrivate("Vel");
  });
  it("counts the newest matches at once, and shows their rows after late callbacks", async () => {
    await show("/scorecard/former");
    const before = rowNames();
    const count = () =>
      Number(document.querySelector(".table-toolbar strong")!.textContent);
    pick(chamber(), "House");
    pick(chamber(), "Senate");
    const matching = demoDataset.members.filter(
      (m) => m.status !== "active" && m.chamber === "Senate",
    );
    expect(matching.length).not.toBe(before.length);
    expect(count()).toBe(matching.length);
    await runCallbacks();
    expect(count()).toBe(matching.length);
    expect(rowNames().sort()).toEqual(matching.map((m) => m.name).sort());
  });
});

it("keeps the fragment when the former-member status or date changes", async () => {
  await show("/scorecard/former#state=California");
  type("Vel");
  choose(select("Member status"), "inactive");
  expect(input().value).toBe("Vel");
  expect(fragment()).toEqual({ q: "Vel", state: "California" });
  const date = screen.getByLabelText("Evidence through") as HTMLInputElement;
  edit(date, date.min, new Event("input", { bubbles: true }));
  expect(search()).toEqual({ status: "inactive", asOf: date.min });
  expect(fragment()).toEqual({ q: "Vel", state: "California" });
  expectPrivate("Vel", "California");
});

describe("no transition at all", () => {
  const results = () => document.querySelector(".directory-results")!;
  const rows = () => results().querySelectorAll("[data-filter-row]").length;
  it("under reduced motion, with typing and filters applied at once", async () => {
    reduced = true;
    await show("/scorecard/former");
    choose(chamber(), "House");
    type("Ve");
    expect(chamber().value).toBe("House");
    expect(input().value).toBe("Ve");
    expect(start).not.toHaveBeenCalled();
    expect(results().className).not.toMatch(/motion-filter/);
  });
  it("above 100 rows, with typing and filters applied at once", async () => {
    await show("/scorecard/former", crowded);
    expect(rows()).toBeGreaterThan(100);
    choose(chamber(), former.chamber);
    type("Crowd");
    expect(chamber().value).toBe(former.chamber);
    expect(input().value).toBe("Crowd");
    expect(rows()).toBe(120);
    expect(start).not.toHaveBeenCalled();
    expect(results().className).not.toMatch(/motion-filter/);
  });
});
