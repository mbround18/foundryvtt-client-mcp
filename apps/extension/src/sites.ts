/** The Firefox permission covering a page's whole site. Match patterns cannot hold a port. */
export function siteOf(address: string): string {
  const { protocol, hostname } = new URL(address);
  if (protocol !== "https:" && protocol !== "http:") throw new Error("Not a website address.");
  return `${protocol}//${hostname}/*`;
}

/** Where Foundry shows the game on an allowed site, with or without a route prefix. */
export const gamePages = (site: string) => {
  const root = site.replace(/\/\*$/, "");
  return [`${root}/game*`, `${root}/*/game*`];
};
