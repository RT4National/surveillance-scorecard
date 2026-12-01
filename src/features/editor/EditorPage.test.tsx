// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { percentLabel } from "../../core/copy";
import { EditorPage } from "./EditorPage";
import { itemImpact } from "./itemImpact";
import { dataset, members, votes, records } from "../../data/demo";
import { rubric, scoreMember } from "../../core/scoring";
import { createHash, webcrypto } from "node:crypto";
import { createPublicationScoring } from "../../core/publication-scores";
const fixture = {
  ...dataset,
  members,
  votes,
  records,
  rubric,
  sources: [],
  coverage: ["Fictional fixture"],
};
let draft = {
  id: "draft-1",
  dataset: fixture,
  summary: "Review fixture",
  version: 1,
  status: "draft",
  author: "author@example.org",
  reviewer: null,
  base_publication_id: null as string | null,
};
beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  draft = {
    ...draft,
    dataset: structuredClone(fixture),
    status: "draft",
    version: 1,
    author: "author@example.org",
    base_publication_id: null,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const path = new URL(input, "http://localhost").pathname;
      const payload = path.endsWith("/session")
        ? { email: "publisher@example.org", role: "publisher" }
        : path.endsWith("/drafts")
          ? [{ ...draft, dataset: undefined }]
          : path.endsWith("/drafts/draft-1")
            ? draft
            : path.endsWith("/status")
              ? { pointer: { revision: 1 } }
              : path.includes("/publications/")
                ? {
                    id: "pub-1",
                    dataset: fixture,
                    digest: createHash("sha256")
                      .update(JSON.stringify(fixture))
                      .digest("hex"),
                  }
                : [];
      return Response.json(payload);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const raw = () =>
  JSON.parse(
    (screen.getByLabelText("Raw scorecard data (JSON)") as HTMLTextAreaElement)
      .value,
  );
const openTab = (name: string) =>
  fireEvent.click(screen.getByRole("tab", { name: new RegExp(name) }));
async function openDraft(label = /Review fixture/) {
  const option = await screen.findByRole("option", { name: label });
  fireEvent.change(screen.getByLabelText("Open a saved draft"), {
    target: { value: (option as HTMLOptionElement).value },
  });
  await screen.findByRole("button", { name: "Discard unsaved changes" });
}
const gradeRow = (name: string) => {
  const table = screen.getByRole("table", { name: "Grade changes" });
  return within(table)
    .getByRole("cell", { name })
    .closest("tr")!
    .querySelectorAll("td");
};
describe("Staff editing workflow", () => {
  it("compares drafts to verified frozen grades, not recalculated historical grades", async () => {
    const scoring = await createPublicationScoring(fixture);
    scoring.scores[members[0].id].grade = "D";
    scoring.scores[members[0].id].value = 47;
    scoring.digest = createHash("sha256")
      .update(JSON.stringify(scoring.scores))
      .digest("hex");
    const p = {
      id: "pub-1",
      dataset: fixture,
      digest: createHash("sha256")
        .update(JSON.stringify(fixture))
        .digest("hex"),
      scoring,
    };
    draft.base_publication_id = "pub-1";
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (...args) => {
      const path = new URL(String(args[0]), "http://localhost").pathname;
      if (path.endsWith("/status"))
        return Response.json({
          pointer: { publication_id: "pub-1", revision: 1 },
        });
      if (path.endsWith("/publications/pub-1")) return Response.json(p);
      return original(...args);
    });
    render(<EditorPage dataset={fixture} />);
    await openDraft();
    openTab("Review & publish");
    await waitFor(() => {
      const cells = gradeRow(members[0].name);
      expect(cells[1].textContent).toBe("D");
      expect(cells[2].textContent).toBe("A+");
    });
    expect(screen.getByText(/grades? go(es)? up/).textContent).toMatch(/^1 /);
  });
  it("loads draft summaries first and fetches only the selected dataset", async () => {
    render(<EditorPage dataset={fixture} />);
    await screen.findByRole("option", { name: /Review fixture/ });
    const fetcher = vi.mocked(fetch);
    expect(
      fetcher.mock.calls.some(([url]) =>
        String(url).endsWith("/drafts/draft-1"),
      ),
    ).toBe(false);
    await openDraft();
    await screen.findByRole("group", { name: "How much should it count?" });
    expect(
      fetcher.mock.calls.filter(([url]) =>
        String(url).endsWith("/drafts/draft-1"),
      ),
    ).toHaveLength(1);
  });
  it("updates structured evidence and grade impact and refuses review of unsaved edits", async () => {
    render(<EditorPage dataset={fixture} />);
    await openDraft();
    openTab("Review & publish");
    const review = screen.getByRole("button", {
      name: "Approve this draft",
    }) as HTMLButtonElement;
    expect(review.disabled).toBe(false);
    openTab("Votes to score");
    const privacy = screen.getByRole("group", {
      name: "Is a YES vote good for privacy?",
    });
    fireEvent.click(within(privacy).getByRole("button", { name: "No" }));
    const edited = raw();
    expect(edited.votes[0].reformVote).toBe("No");
    openTab("Review & publish");
    expect(
      (
        screen.getByRole("button", {
          name: "Approve this draft",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(screen.getByText("Save your changes first.")).toBeTruthy();
    const changed = fixture.members.find(
      (m) =>
        scoreMember(
          m,
          fixture.votes,
          fixture.records,
          fixture.rubric,
          fixture.asOf,
        ).grade !==
        scoreMember(m, edited.votes, edited.records, edited.rubric, edited.asOf)
          .grade,
    );
    expect(changed).toBeTruthy();
    expect(gradeRow(changed!.name)[2].textContent).toBe(
      scoreMember(
        changed!,
        edited.votes,
        edited.records,
        edited.rubric,
        edited.asOf,
      ).grade,
    );
    openTab("Votes to score");
    fireEvent.change(screen.getByLabelText("Why it matters"), {
      target: { value: "New reviewed rationale" },
    });
    expect(raw().votes[0].rationale).toBe("New reviewed rationale");
  });
  it("maps importance buttons to vote weights and preserves custom weights", async () => {
    render(<EditorPage dataset={fixture} />);
    await openDraft();
    const importance = () =>
      screen.getByRole("group", { name: "How much should it count?" });
    // The first demo vote has weight 2
    expect(
      within(importance())
        .getByRole("button", { name: "More" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.click(within(importance()).getByRole("button", { name: "Less" }));
    expect(raw().votes[0].weight).toBe(0.5);
    expect(screen.getByText(/Per-legislator impact/)).toBeTruthy();
    fireEvent.click(
      within(importance()).getByRole("button", { name: "Normal" }),
    );
    expect(raw().votes[0].weight).toBe(1);
    fireEvent.click(within(importance()).getByRole("button", { name: "More" }));
    expect(raw().votes[0].weight).toBe(2);
    const data = raw();
    data.votes[0].weight = 3;
    fireEvent.change(screen.getByLabelText("Raw scorecard data (JSON)"), {
      target: { value: JSON.stringify(data, null, 2) },
    });
    expect(within(importance()).getByText("Custom (3)")).toBeTruthy();
    expect(
      within(importance())
        .getAllByRole("button")
        .every((b) => b.getAttribute("aria-pressed") === "false"),
    ).toBe(true);
    fireEvent.change(screen.getByLabelText("Why it matters"), {
      target: { value: "Unrelated edit" },
    });
    expect(raw().votes[0].weight).toBe(3);
  });
  it("lets staff add an explicitly selected repeated-vote series to a draft", async () => {
    render(<EditorPage dataset={fixture} />);
    await openDraft();
    fireEvent.click(screen.getByText("Repeated-vote series"));
    fireEvent.change(screen.getByLabelText("Series name"), {
      target: { value: "Warrant requirement" },
    });
    fireEvent.change(screen.getByLabelText("Why these votes are comparable"), {
      target: { value: "Both votes test the same warrant requirement." },
    });
    const options = within(
      screen.getByRole("group", { name: "Roll calls in this series" }),
    ).getAllByRole("checkbox");
    fireEvent.click(options[0]);
    fireEvent.click(
      screen.getByRole("button", { name: "Add series to draft" }),
    );
    expect(screen.getByRole("alert").textContent).toMatch(
      /at least two distinct roll calls/,
    );
    fireEvent.click(options[1]);
    fireEvent.click(
      screen.getByRole("button", { name: "Add series to draft" }),
    );
    expect(raw().voteSeries).toMatchObject([
      {
        name: "Warrant requirement",
        chamber: "House",
        rationale: "Both votes test the same warrant requirement.",
        voteIds: [expect.any(String), expect.any(String)],
      },
    ]);
  });
  it("lets staff add and clear the office contact link in a draft", async () => {
    render(<EditorPage dataset={fixture} />);
    await openDraft();
    openTab("Legislators");
    const field = screen.getByLabelText("Official office contact page");
    const url = "https://example.house.gov/contact";
    fireEvent.change(field, { target: { value: url } });
    expect(raw().members[0].contactUrl).toBe(url);
    fireEvent.change(field, { target: { value: "" } });
    expect(raw().members[0].contactUrl).toBeUndefined();
  });
  it("imports bill support through the draft cutoff and rechecks it before adding", async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let sent: Record<string, unknown> = {};
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (!String(input).endsWith("/stage/bill-support"))
        return original(input, init);
      sent = JSON.parse(String(init?.body));
      return Response.json({
        id: "cosponsor-119-hr-2",
        kind: "cosponsorship",
        chamber: "House",
        date: "2025-01-03",
        bill: "H.R. 2",
        officialTitle: "Example bill",
        source: "https://www.congress.gov/bill/119th-congress/house-bill/2",
        records: [
          {
            memberId: members[0].id,
            voteId: "cosponsor-119-hr-2",
            outcome: "Yes",
            partyAtVote: "Democratic",
          },
        ],
        sources: [],
        warnings: [],
        cutoff: sent.asOf,
        supporters: [
          { memberId: members[0].id, role: "cosponsor", date: "2025-01-06" },
        ],
        leftOut: 4,
      });
    });
    render(<EditorPage dataset={fixture} />);
    await openDraft();
    const read = async () => {
      fireEvent.change(screen.getByLabelText("Congress number"), {
        target: { value: "119" },
      });
      fireEvent.change(screen.getByLabelText(/^Bill number/), {
        target: { value: "H.R. 2" },
      });
      fireEvent.click(
        screen.getByRole("button", { name: "Read bill support" }),
      );
      return (await screen.findByRole("button", {
        name: "Add reviewed bill support to draft",
      })) as HTMLButtonElement;
    };
    let add = await read();
    expect(sent).toEqual({ bill: "H.R. 2", congress: 119, asOf: fixture.asOf });
    expect(add.disabled).toBe(false);
    expect(
      screen.getByText(`Cutoff ${fixture.asOf} · 4 later sign-ons left out`),
    ).toBeTruthy();
    const cells = within(
      screen.getByRole("table", { name: "Sign-on dates" }),
    ).getAllByRole("row")[1];
    expect(cells.textContent).toBe(`${members[0].name}Cosponsor2025-01-06`);

    const edited = { ...raw(), asOf: "2026-09-01" };
    fireEvent.change(screen.getByLabelText("Raw scorecard data (JSON)"), {
      target: { value: JSON.stringify(edited) },
    });
    add = screen.getByRole("button", {
      name: "Add reviewed bill support to draft",
    }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    expect(
      screen.getByText("The evidence cutoff changed. Read bill support again."),
    ).toBeTruthy();

    add = await read();
    expect(sent.asOf).toBe("2026-09-01");
    expect(add.disabled).toBe(false);
  });
  it("keeps bill details when the same bill is read again, but not for another bill", async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let fail = false;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (!String(input).endsWith("/stage/bill-support"))
        return original(input, init);
      if (fail)
        return Response.json({ error: "Source offline" }, { status: 502 });
      const { bill, asOf } = JSON.parse(String(init?.body));
      const number = bill.replace(/\D/g, "");
      const id = `cosponsor-119-hr-${number}`;
      return Response.json({
        id,
        kind: "cosponsorship",
        chamber: "House",
        date: "2025-01-03",
        bill,
        officialTitle: `Example bill ${number}`,
        source: `https://www.congress.gov/bill/119th-congress/house-bill/${number}`,
        records: [
          {
            memberId: members[0].id,
            voteId: id,
            outcome: "Yes",
            partyAtVote: "Democratic",
          },
        ],
        sources: [
          {
            url: `https://www.congress.gov/bill/119th-congress/house-bill/${number}/cosponsors`,
            retrievedAt: "2026-09-01T00:00:00Z",
            sha256: "0".repeat(64),
            bytes: 1,
          },
        ],
        warnings: [],
        cutoff: asOf,
        supporters: [
          { memberId: members[0].id, role: "cosponsor", date: "2025-01-06" },
        ],
        leftOut: 0,
      });
    });
    const addName = "Add reviewed bill support to draft";
    const addButton = () =>
      screen.findByRole<HTMLButtonElement>("button", { name: addName });
    const submit = () =>
      fireEvent.click(
        screen.getByRole("button", { name: "Read bill support" }),
      );
    const type = (bill: string) =>
      fireEvent.change(screen.getByLabelText(/^Bill number/), {
        target: { value: bill },
      });
    const form = async () => (await addButton()).closest("form")!;
    const values = async () =>
      Object.fromEntries(new FormData(await form()).entries());
    const details = {
      title: "Short name",
      administration: "Example",
      presidentParty: "Republican",
      reformVote: "No",
      weight: "2.5",
      topic: "Privacy",
      rationale: "It matters.",
    };
    const blank = {
      title: "Example bill 3",
      administration: "",
      reformVote: "",
      presidentParty: "",
      weight: "1",
      topic: "",
      rationale: "",
    };

    render(<EditorPage dataset={fixture} />);
    await openDraft();
    fireEvent.change(screen.getByLabelText("Congress number"), {
      target: { value: "119" },
    });
    type("H.R. 2");
    submit();
    const review = await form();
    for (const [name, value] of Object.entries(details))
      fireEvent.change(review.querySelector(`[name="${name}"]`)!, {
        target: { value },
      });

    fireEvent.change(screen.getByLabelText("Raw scorecard data (JSON)"), {
      target: { value: JSON.stringify({ ...raw(), asOf: "2026-09-01" }) },
    });
    // The old read stays blocked until it is read again, even with details kept.
    expect((await addButton()).disabled).toBe(true);
    submit();
    await waitFor(async () => expect((await addButton()).disabled).toBe(false));
    expect(await values()).toEqual(details);

    fail = true;
    submit();
    await screen.findByRole("alert");
    expect(screen.queryByRole("button", { name: addName })).toBeNull();
    fail = false;
    submit();
    expect(await values()).toEqual(details);

    // Retyping the same bill number keeps them too.
    type("H.R. 22");
    type("H.R. 2");
    submit();
    expect(await values()).toEqual(details);

    type("H.R. 3");
    submit();
    expect(await values()).toEqual(blank);
    type("H.R. 2");
    submit();
    expect(await values()).toEqual({ ...blank, title: "Example bill 2" });

    const again = await form();
    for (const [name, value] of Object.entries(details))
      fireEvent.change(again.querySelector(`[name="${name}"]`)!, {
        target: { value },
      });
    fireEvent.click(await addButton());
    await waitFor(() =>
      expect(
        raw().votes.some((v: { id: string }) => v.id === "cosponsor-119-hr-2"),
      ).toBe(true),
    );
    // Adding the bill finishes it, so its details are not offered again.
    type("H.R. 2");
    submit();
    expect(await values()).toEqual({ ...blank, title: "Example bill 2" });
  });
  it("does not carry bill details into a new draft", async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (!String(input).endsWith("/stage/bill-support"))
        return original(input, init);
      const { bill, asOf } = JSON.parse(String(init?.body));
      return Response.json({
        id: "cosponsor-119-hr-2",
        kind: "cosponsorship",
        chamber: "House",
        date: "2025-01-03",
        bill,
        officialTitle: "Example bill",
        source: "https://www.congress.gov/bill/119th-congress/house-bill/2",
        records: [],
        sources: [],
        warnings: [],
        cutoff: asOf,
        supporters: [],
        leftOut: 0,
      });
    });
    const startNew = async () => {
      const button = await screen.findByRole<HTMLButtonElement>("button", {
        name: "Start a new draft",
      });
      await waitFor(() => expect(button.disabled).toBe(false));
      fireEvent.click(button);
      await screen.findByLabelText("Congress number");
    };
    const field = (label: string | RegExp, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    const weight = async () =>
      (
        await screen.findByRole("button", {
          name: "Add reviewed bill support to draft",
        })
      )
        .closest("form")!
        .querySelector<HTMLInputElement>('[name="weight"]')!;
    const read = async () => {
      field("Congress number", "119");
      field(/^Bill number/, "H.R. 2");
      fireEvent.click(
        screen.getByRole("button", { name: "Read bill support" }),
      );
      return weight();
    };

    render(<EditorPage dataset={fixture} />);
    await startNew();
    fireEvent.change(await read(), { target: { value: "7" } });
    // Retyping closes the form, but keeps its details for this draft.
    field(/^Bill number/, "H.R. 22");
    expect((await read()).value).toBe("7");
    field(/^Bill number/, "H.R. 22");

    await startNew();
    expect((await read()).value).toBe("1");
    // An open form does not carry over either.
    fireEvent.change(await weight(), { target: { value: "7" } });
    await startNew();
    expect(
      screen.queryByRole("button", {
        name: "Add reviewed bill support to draft",
      }),
    ).toBeNull();
  });
  it("does not carry details entered while a correction draft loads into it", async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let finishLoading!: () => void;
    const loading = new Promise<void>((resolve) => (finishLoading = resolve));
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = String(input);
      if (path.includes("/publications/")) await loading;
      if (!path.endsWith("/stage/bill-support")) return original(input, init);
      const { bill, asOf } = JSON.parse(String(init?.body));
      return Response.json({
        id: "cosponsor-119-hr-2",
        kind: "cosponsorship",
        chamber: "House",
        date: "2025-01-03",
        bill,
        officialTitle: "Example bill",
        source: "https://www.congress.gov/bill/119th-congress/house-bill/2",
        records: [],
        sources: [],
        warnings: [],
        cutoff: asOf,
        supporters: [],
        leftOut: 0,
      });
    });
    const field = (label: string | RegExp, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    const read = async () => {
      field("Congress number", "119");
      field(/^Bill number/, "H.R. 2");
      fireEvent.click(
        screen.getByRole("button", { name: "Read bill support" }),
      );
      const add = await screen.findByRole("button", {
        name: "Add reviewed bill support to draft",
      });
      return add
        .closest("form")!
        .querySelector<HTMLInputElement>('[name="weight"]')!;
    };

    render(<EditorPage dataset={fixture} />);
    const start = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Start a new draft",
    });
    await waitFor(() => expect(start.disabled).toBe(false));
    fireEvent.click(start);
    openTab("History");
    field("ID of the published version to correct", "pub-1");
    fireEvent.click(
      screen.getByRole("button", { name: "Start a correction draft" }),
    );
    openTab("Votes to score");
    fireEvent.change(await read(), { target: { value: "7" } });

    finishLoading();
    await screen.findByText(/copied into a new, unsaved correction draft/);
    expect(
      screen.queryByRole("button", {
        name: "Add reviewed bill support to draft",
      }),
    ).toBeNull();
    expect((await read()).value).toBe("1");
  });
  describe("impact preview starting point", () => {
    const [a, b] = [votes[2], votes[3]];
    const pick = (id: string) =>
      fireEvent.change(screen.getByLabelText("Choose a vote"), {
        target: { value: id },
      });
    const weigh = (name: "Less" | "Normal" | "More") =>
      fireEvent.click(
        within(
          screen.getByRole("group", { name: "How much should it count?" }),
        ).getByRole("button", { name }),
      );
    const impact = () => screen.queryByText(/Per-legislator impact/);
    const expectStart = (id: string, weight: number) => {
      const current: typeof fixture = raw();
      const before = {
        ...current,
        votes: current.votes.map((v) => (v.id === id ? { ...v, weight } : v)),
      };
      const label = (s: { grade: string; value: number | null }) =>
        s.value === null
          ? "Not graded"
          : `${s.grade} · ${percentLabel(s.value)}`;
      const table = screen.getByRole("table", {
        name: "Grades and alignment for this draft change",
        hidden: true,
      });
      expect(
        [...table.querySelectorAll("tbody tr")].map((row) =>
          [...row.children].map((cell) => cell.textContent),
        ),
      ).toEqual(
        itemImpact(before, current, id).map((row) => [
          row.name,
          label(row.before),
          label(row.after),
        ]),
      );
    };

    it("keeps each item's original values while staff edit others", async () => {
      render(<EditorPage dataset={fixture} />);
      await openDraft();
      pick(a.id);
      weigh("More");
      expectStart(a.id, 1);
      pick(b.id);
      weigh("More");
      expectStart(b.id, 1);
      pick(a.id);
      weigh("Less");
      expectStart(a.id, 1);
      weigh("Normal");
      expect(impact()).toBeNull();
      pick(b.id);
      expectStart(b.id, 1);
    });

    it("clears the preview when an item returns to its original values", async () => {
      render(<EditorPage dataset={fixture} />);
      await openDraft();
      pick(a.id);
      weigh("More");
      pick(b.id);
      weigh("More");
      pick(a.id);
      weigh("Normal");
      expect(impact()).toBeNull();
    });

    it("survives a tab change and resets when changes are discarded", async () => {
      render(<EditorPage dataset={fixture} />);
      await openDraft();
      pick(a.id);
      weigh("More");
      openTab("Review & publish");
      openTab("Votes to score");
      pick(a.id);
      weigh("Less");
      expectStart(a.id, 1);
      fireEvent.click(
        screen.getByRole("button", { name: "Discard unsaved changes" }),
      );
      expect(raw().votes[2].weight).toBe(1);
      expect(impact()).toBeNull();
    });

    it("resets when the draft is saved, but not when saving fails", async () => {
      let fails = true;
      const original = vi.mocked(fetch).getMockImplementation()!;
      vi.mocked(fetch).mockImplementation(async (input, init) => {
        if (init?.method !== "PUT") return original(input, init);
        if (fails)
          return Response.json({ error: "Save refused" }, { status: 422 });
        draft = { ...draft, dataset: JSON.parse(String(init.body)).dataset };
        return Response.json({ id: draft.id });
      });
      render(<EditorPage dataset={fixture} />);
      await openDraft();
      pick(a.id);
      weigh("More");
      const save = screen.getByRole("button", { name: "Save draft" });
      fireEvent.click(save);
      await screen.findByText("Save refused");
      expectStart(a.id, 1);

      fails = false;
      fireEvent.click(save);
      await screen.findByText(/^Draft saved/);
      expect(raw().votes[2].weight).toBe(2);
      expect(impact()).toBeNull();
      weigh("Less");
      expectStart(a.id, 2);
    });

    it("resets when another draft is opened or started", async () => {
      const other = structuredClone({
        ...draft,
        id: "draft-2",
        summary: "Other draft",
      });
      other.dataset.votes[2].weight = 2;
      const corrected = structuredClone(fixture);
      corrected.votes[2].weight = 0.5;
      const original = vi.mocked(fetch).getMockImplementation()!;
      vi.mocked(fetch).mockImplementation(async (input, init) => {
        const path = String(input);
        if (path.endsWith("/drafts")) return Response.json([draft, other]);
        if (path.endsWith("/drafts/draft-2")) return Response.json(other);
        if (path.includes("/publications/"))
          return Response.json({
            id: "pub-1",
            dataset: corrected,
            digest: createHash("sha256")
              .update(JSON.stringify(corrected))
              .digest("hex"),
          });
        return original(input, init);
      });
      render(<EditorPage dataset={fixture} />);
      await openDraft();
      pick(a.id);
      weigh("More");
      await openDraft(/Other draft/);
      await screen.findByDisplayValue("Other draft");
      pick(a.id);
      expect(impact()).toBeNull();
      weigh("Less");
      expectStart(a.id, 2);

      await waitFor(() =>
        expect(
          screen.getByRole<HTMLButtonElement>("button", {
            name: "Start a new draft",
          }).disabled,
        ).toBe(false),
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Start a new draft" }),
      );
      pick(a.id);
      expect(impact()).toBeNull();
      weigh("More");
      expectStart(a.id, 1);

      openTab("History");
      fireEvent.change(
        screen.getByLabelText("ID of the published version to correct"),
        { target: { value: "pub-1" } },
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Start a correction draft" }),
      );
      await screen.findByText(/copied into a new, unsaved correction draft/);
      openTab("Votes to score");
      pick(a.id);
      expect(impact()).toBeNull();
      weigh("Normal");
      expectStart(a.id, 0.5);
    });

    it("starts a new item from its values before the first scoring edit", async () => {
      render(<EditorPage dataset={fixture} />);
      await openDraft();
      fireEvent.click(screen.getByRole("button", { name: "Add a vote" }));
      const added = raw().votes.at(-1).id;
      const noRecords = () =>
        screen.queryByText("No legislators have a record on this item.");
      expect(noRecords()).toBeNull();
      weigh("More");
      pick(a.id);
      weigh("More");
      pick(added);
      expect(noRecords()).toBeTruthy();
      weigh("Normal");
      expect(noRecords()).toBeNull();
    });
  });
  it("previews retirement and removes the item only after confirmation", async () => {
    render(<EditorPage dataset={fixture} />);
    await openDraft();
    const current = (): typeof fixture => raw();
    const id = current().votes[0].id;
    fireEvent.click(screen.getByRole("button", { name: "Preview retirement" }));
    expect(screen.getByText(/Per-legislator impact/)).toBeTruthy();
    expect(current().votes.some((vote) => vote.id === id)).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Cancel retirement" }));
    expect(current().votes.some((vote) => vote.id === id)).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Preview retirement" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Retire item from draft" }),
    );
    expect(current().votes.some((vote) => vote.id === id)).toBe(false);
    expect(current().records.some((record) => record.voteId === id)).toBe(
      false,
    );
  });
  it("explains why a draft cannot be approved by its author", async () => {
    draft = { ...draft, author: "publisher@example.org" };
    render(<EditorPage dataset={fixture} />);
    await openDraft();
    openTab("Review & publish");
    const approve = screen.getByRole("button", {
      name: "Approve this draft",
    }) as HTMLButtonElement;
    expect(approve.disabled).toBe(true);
    expect(
      screen.getByText(
        "Someone other than the author must approve this draft.",
      ),
    ).toBeTruthy();
    expect(
      screen
        .getByText("Waiting for review")
        .closest("li")
        ?.getAttribute("aria-current"),
    ).toBe("step");
  });
  it("clones an immutable publication into an editable correction draft", async () => {
    render(<EditorPage dataset={fixture} />);
    await screen.findByText(/publisher@example.org/);
    openTab("History");
    fireEvent.change(
      screen.getByLabelText("ID of the published version to correct"),
      { target: { value: "pub-1" } },
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Start a correction draft" }),
    );
    await screen.findByText(
      "The published version was copied into a new, unsaved correction draft.",
    );
    expect(
      (screen.getByLabelText("Describe your changes") as HTMLInputElement)
        .value,
    ).toBe("Correction to published version pub-1");
    const edited = raw();
    expect(edited.id).not.toBe(fixture.id);
    expect(edited.votes).toEqual(fixture.votes);
    openTab("Votes to score");
    fireEvent.click(screen.getByRole("button", { name: "Add a vote" }));
    expect(raw().votes).toHaveLength(votes.length + 1);
    expect(fixture.votes).toHaveLength(votes.length);
  });
  it("blocks publishing after editing an approved rubric", async () => {
    draft = { ...draft, status: "review" };
    render(<EditorPage dataset={fixture} />);
    await openDraft(/Review fixture/);
    openTab("Review & publish");
    expect(
      (screen.getByRole("button", { name: "Publish" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    openTab("Grading rules");
    fireEvent.change(
      screen.getByLabelText("Votes needed before we give a grade"),
      { target: { value: "10" } },
    );
    await waitFor(() => expect(raw().rubric.minVotes).toBe(10));
    fireEvent.click(
      screen.getByRole("button", {
        name: "Increase: Votes needed before we give a grade",
      }),
    );
    expect(raw().rubric.minVotes).toBe(11);
    openTab("Review & publish");
    expect(
      (screen.getByRole("button", { name: "Publish" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });
  it("keeps grade cutoffs in order and never asks for JSON outside developer tools", async () => {
    render(<EditorPage dataset={fixture} />);
    await openDraft();
    openTab("Grading rules");
    fireEvent.change(screen.getByLabelText("Lowest score for a B"), {
      target: { value: "99" },
    });
    const bands = raw().rubric.gradeBands;
    expect(bands[2]).toEqual({ label: "B", minimum: 89 });
    expect(bands.map((b: { minimum: number }) => b.minimum)).toEqual([
      97, 90, 89, 65, 50, 0,
    ]);
    const workspace = screen.getByRole("tabpanel");
    expect(within(workspace).queryByText(/JSON/)).toBeNull();
  });
});
