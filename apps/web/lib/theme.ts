export function switchSky(
  night = !document.documentElement.hasAttribute("data-night"),
) {
  document.documentElement.toggleAttribute("data-night", night);
  try {
    localStorage.setItem("veeria-theme", night ? "night" : "day");
  } catch {
    /* Private browsing can disable local storage. */
  }
}
