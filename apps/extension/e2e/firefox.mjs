// A throwaway Firefox for the tests. Selenium, because Playwright cannot install extensions in Firefox.
import { Builder, By, until } from "selenium-webdriver";
import firefox from "selenium-webdriver/firefox.js";

const UUID = "5b1f8a52-6a0e-4c0b-9d0e-3f6f3c1d2a77";
/** Not the default, which a real session on this computer may be using. */
export const PORT = "30199";

export async function startFirefox() {
  const options = new firefox.Options().addArguments("-headless");
  options.setPreference("extensions.webextensions.uuids", JSON.stringify({ "foundryvtt-client-mcp@mbround18": UUID }));
  // Firefox's own "allow access?" prompt cannot be clicked from WebDriver; this accepts it.
  options.setPreference("extensions.webextOptionalPermissionPrompts", false);
  // The extension dials the default port until the test changes it. Keep it away from the developer's own server.
  options.setPreference("network.security.ports.banned", "30117");
  const service = new firefox.ServiceBuilder().addArguments("--allow-system-access");
  return new Builder().forBrowser("firefox").setFirefoxOptions(options).setFirefoxService(service).build();
}

/** WebDriver may not navigate to extension pages, so the browser itself opens the tab. */
export async function openPopupInTab(driver, gameTab) {
  await driver.setContext(firefox.Context.CHROME);
  await driver.executeScript(
    `gBrowser.selectedTab = gBrowser.addTab(arguments[0], {
       triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });`,
    `moz-extension://${UUID}/popup.html`,
  );
  await driver.setContext(firefox.Context.CONTENT);
  const handles = await driver.wait(async () => {
    const all = await driver.getAllWindowHandles();
    return all.length > 1 && all;
  }, 10_000);
  await driver.switchTo().window(handles.find((h) => h !== gameTab));
}

export const popupShows = (driver, state) => driver.wait(until.elementLocated(By.css(`#status[data-state="${state}"]`)), 15_000);
export const popupText = (driver, id, text) => driver.wait(until.elementTextContains(driver.findElement(By.id(id)), text), 15_000);
