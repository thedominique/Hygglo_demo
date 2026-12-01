import assert from "node:assert/strict";
import test from "node:test";
import { isCurrentPageNavigation, isRouteChangeNavigation, navigationScrollBehavior, routeEnterDuration } from "../lib/header-navigation";
const click = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false };
const here = "https://demo.example/?sort=price-asc&city=Stockholm";
test("same-page Rent preserves catalogue query by requesting only a scroll", () => {
  assert.equal(isCurrentPageNavigation(click, "/", here), true);
  assert.equal(isCurrentPageNavigation(click, "/about", "https://demo.example/about"), true);
  assert.equal(isCurrentPageNavigation(click, "/create", "https://demo.example/create"), true);
});
test("new routes, fragments, external and browser gestures retain native navigation", () => {
  for (const href of ["/about", "/#catalogue", "https://elsewhere.example/"]) assert.equal(isCurrentPageNavigation(click, href, here), false);
  for (const modifier of ["metaKey", "ctrlKey", "shiftKey", "altKey", "defaultPrevented"]) assert.equal(isCurrentPageNavigation({ ...click, [modifier]: true }, "/", here), false);
  assert.equal(isCurrentPageNavigation({ ...click, button: 1 }, "/", here), false);
  assert.equal(isCurrentPageNavigation(click, "/", here, "_blank"), false);
});
test("reduced motion scrolls instantly; ordinary navigation scrolls smoothly", () => {
  assert.equal(navigationScrollBehavior(true), "instant");
  assert.equal(navigationScrollBehavior(false), "smooth");
});
test("only plain clicks to another pathname get the route enter fade; reduced motion gets none", () => {
  assert.equal(isRouteChangeNavigation(click, "/", "https://demo.example/about"), true);
  assert.equal(isRouteChangeNavigation(click, "/about", here), true);
  for (const href of ["/", "/?q=bike", "/#catalogue", "https://elsewhere.example/about"]) assert.equal(isRouteChangeNavigation(click, href, here), false);
  for (const modifier of ["metaKey", "ctrlKey", "shiftKey", "altKey", "defaultPrevented"]) assert.equal(isRouteChangeNavigation({ ...click, [modifier]: true }, "/", "https://demo.example/about"), false);
  assert.equal(isRouteChangeNavigation(click, "/", "https://demo.example/about", "_blank"), false);
  assert.equal(routeEnterDuration(true), 0);
  assert.ok(routeEnterDuration(false) >= 200 && routeEnterDuration(false) <= 250);
});
