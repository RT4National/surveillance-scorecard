// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { SeriesTrend } from "../../core/seriesTrends";
import { SeriesTrends } from "./SeriesTrends";

afterEach(cleanup);

it("prints the vote share, denominator and exclusions, then splits by party", () => {
  const none = { forReform: 0, cast: 0, didNotVote: 0 };
  const series: SeriesTrend[] = [
    {
      id: "test",
      name: "Warrants",
      chamber: "House",
      rationale: "Same requirement",
      points: [
        {
          voteId: "test-vote",
          title: "Warrant requirement",
          bill: "H.R. 2",
          date: "2025-01-10",
          presidentParty: "Democratic",
          total: { forReform: 2, cast: 4, didNotVote: 1 },
          byParty: {
            Democratic: { forReform: 2, cast: 2, didNotVote: 1 },
            Republican: { forReform: 0, cast: 2, didNotVote: 0 },
            Independent: none,
          },
          notInOffice: 3,
        },
      ],
    },
  ];
  render(<SeriesTrends series={series} publicationId="archived" />);
  expect(
    screen
      .getByRole("link", { name: /2025.*Warrant requirement/ })
      .getAttribute("href"),
  ).toBe("/scorecard/legislation/test-vote?publication=archived");
  expect(screen.getByText("Democratic White House")).toBeTruthy();
  expect(
    screen.getByText("50% for reform · 2 of 4 recorded ballots"),
  ).toBeTruthy();
  expect(
    screen.getByText("Recorded: 1 did not vote · 3 not in office"),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: "Split by party" }));
  expect(
    screen.getByText(/100% for reform · 2 of 2 recorded ballots/),
  ).toBeTruthy();
  expect(
    screen.getByText(/^0% for reform · 0 of 2 recorded ballots/),
  ).toBeTruthy();
  expect(screen.queryByText("Independent ·")).toBeNull();
});

const none = { forReform: 0, cast: 0, didNotVote: 0 };
const noneByParty = { Democratic: none, Republican: none, Independent: none };
const seriesOf = (
  point: Partial<SeriesTrend["points"][number]>,
): SeriesTrend[] => [
  {
    id: "test",
    name: "Warrants",
    chamber: "House",
    rationale: "Same requirement",
    points: [
      {
        voteId: "v",
        title: "Title",
        bill: "H.R. 2",
        date: "2025-01-10",
        presidentParty: "Democratic",
        total: none,
        byParty: noneByParty,
        notInOffice: 0,
        ...point,
      },
    ],
  },
];

it("makes no claim about a roll call with no records", () => {
  const { container } = render(<SeriesTrends series={seriesOf({})} />);
  expect(screen.getByText("No recorded ballots")).toBeTruthy();
  expect(container.textContent).not.toMatch(/ballots cast|did not vote|0 /);
  fireEvent.click(screen.getByRole("checkbox", { name: "Split by party" }));
  expect(screen.getByText("No recorded ballots")).toBeTruthy();
  expect(container.textContent).not.toMatch(/ballots cast|did not vote|0 /);
});

it("says the figures are recorded ballots, not the official result", () => {
  render(<SeriesTrends series={seriesOf({})} />);
  expect(
    screen.getByRole("heading", {
      name: "Recorded ballots on repeated reform questions",
    }),
  ).toBeTruthy();
  expect(screen.queryByText(/How Congress voted/)).toBeNull();
  expect(
    screen.getByText(
      "Recorded ballots, not official totals. Missing records are unknown.",
    ),
  ).toBeTruthy();
});

it("keeps recorded non-votes distinct from missing records", () => {
  const absent = { ...none, didNotVote: 2 };
  render(
    <SeriesTrends
      series={seriesOf({
        total: absent,
        byParty: { ...noneByParty, Republican: absent },
      })}
    />,
  );
  expect(screen.getByText("No recorded Yes or No votes")).toBeTruthy();
  expect(
    screen.getByText("Recorded: 2 did not vote · 0 not in office"),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: "Split by party" }));
  expect(screen.getByText(/No recorded Yes or No votes/)).toBeTruthy();
  expect(screen.queryByText(/No recorded ballots/)).toBeNull();
});
