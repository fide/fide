# Fide sign-in artwork

Official artwork retrieved on November 15, 2026. `light` and `dark` name the
background appearance; black artwork is used on light backgrounds and white
artwork on dark backgrounds. Google and Microsoft share one asset across themes.
All four are rendered by `FideSocialIcon`.

| Files           | Official source                                                                                                                                                                                                                                       | Selected artwork                                                                              |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `apple-*.svg`   | [Apple Design Resources](https://developer.apple.com/design/resources/), [download](https://devimages-cdn.apple.com/design/resources/download/Logo-Sign-in-with-Apple.dmg)                                                                            | `Sign in with Apple - Logo Only/SVG/Logo - SIWA - Logo-only - Black.svg` and `White.svg`      |
| `github-*.svg`  | [GitHub Brand Toolkit](https://brand.github.com/foundations/logo), [download](https://brand.github.com/GitHub_Logos.zip)                                                                                                                              | `GitHub Logos/SVG/GitHub_Invertocat_Black.svg` and `GitHub_Invertocat_White.svg`              |
| `microsoft.svg` | [Microsoft sign-in branding](https://learn.microsoft.com/en-us/entra/identity-platform/howto-add-branding-in-apps), [SVG](https://learn.microsoft.com/en-us/entra/identity-platform/media/howto-add-branding-in-apps/ms-symbollockup_mssymbol_19.svg) | Microsoft symbol                                                                              |
| `google.svg`    | [Google sign-in branding](https://developers.google.com/identity/branding-guidelines), “Render HTML Button Element” configurator                                                                                                                      | Five SVG paths from the configurator, retaining its `0 0 48 48` viewBox, geometry, and colors |

GitHub and Microsoft files are copied unchanged from their downloads. Apple uses
the original logo path and fill, with the button background rectangle removed and
the viewBox cropped to `18 16 20 20` so the logo fits our existing icon-sized slot.
Preserve the original logo geometry and colors when updating.
These are brand assets subject to their owners' usage guidelines, not application
theme colors or artwork covered by this repository's code license.

Google's guidelines now describe a gradient G, but its HTML configurator still
supplies the solid-color version used here. The downloadable gradient SVGs use
HTML `foreignObject` content, which does not render inside an SVG loaded through
`<img>`. Review Google's official exports again when updating; do not substitute
an unverified third-party gradient or reconstruct the logo by hand.
