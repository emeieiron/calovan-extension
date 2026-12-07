// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { createGlass, createSpring } from "../src/ui/liquidGlass/engine";

describe("liquidGlass engine multi-root extension support", () => {
  it("scopes SVG filter defs inside a ShadowRoot for content-script overlays", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: "open" });
    const target = document.createElement("div");
    shadow.appendChild(target);

    const ctrl = createGlass(target, { mode: "content", radius: 24, sync: true });
    const shadowSvg = shadow.querySelector("svg");
    expect(shadowSvg).not.toBeNull();
    expect(shadowSvg?.querySelector("defs filter")).not.toBeNull();

    ctrl.destroy();
    expect(shadowSvg?.querySelector("defs filter")).toBeNull();
    host.remove();
  });

  it("scopes SVG filter defs inside a secondary Document for Document PiP portals", () => {
    const pipDoc = document.implementation.createHTMLDocument("Calovan PiP");
    const target = pipDoc.createElement("div");
    pipDoc.body.appendChild(target);

    const ctrl = createGlass(target, { mode: "content", radius: 20, sync: true });
    const pipSvg = pipDoc.body.querySelector("svg");
    expect(pipSvg).not.toBeNull();
    expect(pipSvg?.querySelector("defs filter")).not.toBeNull();

    ctrl.destroy();
    expect(pipSvg?.querySelector("defs filter")).toBeNull();
  });

  it("createSpring supports immediate jumps and stop cleanly", () => {
    const updates: number[] = [];
    const spring = createSpring(0, (v) => updates.push(v));
    spring.set(42, { immediate: true });
    expect(spring.value).toBe(42);
    expect(spring.target).toBe(42);
    expect(updates[updates.length - 1]).toBe(42);
    spring.stop();
  });
});
