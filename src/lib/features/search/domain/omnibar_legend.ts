export const OMNIBAR_LEGEND: ReadonlyArray<{
  prefixes: readonly string[];
  description: string;
}> = [
  { prefixes: [">"], description: "Run a command" },
  { prefixes: ["@"], description: "Go to a heading in this note" },
  { prefixes: ["#"], description: "Notes with a tag" },
  { prefixes: [":"], description: "Go to a line" },
  { prefixes: ["content:"], description: "Search inside notes" },
  { prefixes: ["title:"], description: "Match note titles" },
  { prefixes: ["path:"], description: "Limit to a folder" },
];
