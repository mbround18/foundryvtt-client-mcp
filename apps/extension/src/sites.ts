/** The Firefox permission covering a page's whole site. Match patterns cannot hold a port. */
export function siteOf(address: string): string {
  const { protocol, hostname } = new URL(address);
  if (protocol !== "https:" && protocol !== "http:") throw new Error("Not a website address.");
  return `${protocol}//${hostname}/*`;
}

/** One of Foundry's pages on an allowed site, with or without a route prefix. */
const pages = (site: string, name: string) => {
  const root = site.replace(/\/\*$/, "");
  return [`${root}/${name}*`, `${root}/*/${name}*`];
};
export const gamePages = (site: string) => pages(site, "game");
export const loginPages = (site: string) => pages(site, "join");

/** Match patterns cannot end exactly at "/game", so they also find pages such as "/games". */
export const isPage = (address: string, name: "game" | "join") => new RegExp(`/${name}/?$`).test(new URL(address).pathname);
