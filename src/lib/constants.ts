/** Shared AIOS branding + product constants. Single source of truth. */

export const APP_NAME = "AIOS";
export const APP_FULL_NAME = "AIOS Platform";
export const APP_DESCRIPTION =
  "Artificial Intelligence Operating Systems for life and business.";

export const PRODUCTS = {
  harmony: {
    name: "Harmony",
    tagline: "Your AI Chief of Staff",
    description:
      "Harmony is the AI Chief of Staff for your life and business — it understands what you need, coordinates a workforce of AI specialists behind the scenes, and delivers the result. You work with one intelligence; Harmony handles the rest.",
  },
} as const;

/** AIOS guiding principles — surfaced in marketing + docs. */
export const AIOS_PRINCIPLES = [
  "Human in control",
  "Trust before automation",
  "Global first",
  "Accessibility first",
  "Users own their data",
] as const;
