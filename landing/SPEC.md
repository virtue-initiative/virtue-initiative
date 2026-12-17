# Landing Site

Only the roadmap, the issue report form, the Android update feed, the help pages' contact box, the third party notices and holding content back for a release are specified so far. Other pages of the site have no sections here yet.

## LAND-001 Overview

The landing site is the public website at virtueinitiative.org. This spec defines the pages that people read to learn what Virtue is and where it is going. It describes what a visitor sees, not how the site is built.

## LAND-002 Roadmap page

The site MUST have a page at `/roadmap`, called "Plans and progress" for visitors (the word "roadmap" is developer jargon, so it appears only in the URL). It tells visitors what the Virtue Initiative has shipped, what it is working on, and what it plans to do next, so that someone can see where the project stands without reading GitHub.

The page MUST have a heading "Plans and progress" and a short introduction. The introduction MUST say that the page shows plans and that plans can change or slip, and where to send feedback (LAND-008). The page title MUST follow the site's usual pattern, "Plans and Progress - The Virtue Initiative", and the page MUST have a meta description.

The page MUST be readable without JavaScript and MUST work on a phone-width screen.

## LAND-003 Statuses

Every roadmap item MUST have exactly one status:

| Status        | Meaning                                           |
| ------------- | ------------------------------------------------- |
| `in-progress` | Someone is working on it now.                     |
| `planned`     | We intend to build it, and it is not started yet. |
| `exploring`   | We are considering it and have not decided.       |
| `shipped`     | Released to users.                                |

The page MUST show items grouped by status, in this order: In progress, Planned, Exploring, Shipped. A status with no items MUST be left out. Each group MUST say in one sentence what its status means, using the meanings above in plain words, so that "Exploring" is not read as a promise. The page MUST NOT show dates or time estimates for items that are not shipped.

The page MUST be a single column of grouped lists. It MUST NOT lay the statuses out as side-by-side columns, and it MUST NOT offer filters.

The Shipped group SHOULD be limited to the most recent items, so that it does not push the open items far down the page.

## LAND-004 Items

An item MUST have a title, a status and a description of one or two sentences, written for users and not for developers. It MAY have an area label and an issue link (LAND-007). An item with the status `shipped` MUST also have the month it shipped, and MAY have the version that shipped it.

An item's area, if it has one, MUST be one of: Web app, Windows, Mac, Linux, Android, iPhone, Browser extension, Server, Website. An item that covers every platform MUST have no area. The area MUST be shown on the item as a label.

## LAND-005 Content source

Roadmap items MUST live in the repository in one YAML file, `landing/src/content/roadmap.yaml`, with the fields of LAND-004. A file with missing or invalid fields, an unknown status or area, or a repeated item id MUST fail the build, so that a typo cannot reach the live site. Changing the roadmap is an ordinary pull request, and the page is rebuilt when it is deployed.

The page MUST NOT call GitHub or any other service from the visitor's browser, and the build MUST NOT need the network to render it.

## LAND-006 Ordering within a status

Within `in-progress`, `planned` and `exploring`, items MUST appear in the order they are listed in the file, so that the file's author sets the priority. Shipped items MUST appear newest first, by the month shipped. Shipped items from the same month keep their order in the file.

## LAND-007 Links

When an item has an issue link, its title MUST link to it. The link MUST point to a `github.com/virtue-initiative/virtue-initiative` issue or pull request, and the page MUST show the number next to the title, for example "#918". Without an issue link, the title MUST be plain text. The page MUST NOT show issue state, vote counts or comments.

A shipped item MUST show its month, and its version if it has one. If the site has a release notes post for the item, both MUST link to it, and if not they MUST be plain text. A release notes post is the blog post for the item's version (the post `release-0-1-9` for version 0.1.9), or the post the item names explicitly in a `notes` field for something that has no version, such as the beta release. A `notes` field that names a post that does not exist MUST fail the build.

## LAND-008 Feedback

The page MUST tell visitors how to suggest or ask for something: a link to the project's GitHub issues, and a link to the Discord server. The page SHOULD NOT include a voting system or a form.

## LAND-009 Navigation and discovery

The page MUST be linked from the site footer, with the text "Plans and progress". It SHOULD be linked from the home page and from the About page. The page MUST be included in the sitemap, if the site has one.

## LAND-010 Copy

All text on the roadmap page and in roadmap items MUST follow the copy style checklist in the repository's `AGENTS.md`, and MUST use the names the apps use in their UI.

## LAND-011 Report an issue

The "Report an issue" buttons on the site MUST open a dialog with a required description and an optional contact email, which sends a report to the Virtue Initiative team (API-042). When the contact email is blank, "Send report" MUST NOT send yet. The same dialog MUST show "We can't reply to you without your email address." with "Add email" and "Send anyway". "Add email" MUST return to the form with the description kept and the email field focused. "Send anyway" MUST send the report. With a contact email, "Send report" MUST send without the warning.

## LAND-012 Android update feed

Android builds up to 0.1.10 update themselves from `https://virtueinitiative.org/android-update.json`. Later builds do not read it (CLIENT-037), but the site MUST keep serving it for as long as such installs may exist.

- The feed MUST be `{"version", "url", "sha256"}` for the newest stable release: its tag (dot-separated numbers), the `https` download URL of its `virtue-android-*.apk` asset, and the SHA-256 of that file.
- When any of these is unknown the feed MUST be `{}`, which offers no update, and the site build MUST NOT fail.
- Stable releases MUST keep publishing that APK to GitHub Releases, with the package name `org.virtueinitiative.virtue`, the same signing key, a higher version code than any earlier release, and a minimum Android version of 11.

## LAND-013 Help contact

Every help page MUST end with a "Still need help?" box that offers "Report an issue" (LAND-011) and writes out the support address, help@virtueinitiative.org, as a `mailto:` link. The box MUST NOT offer a button that only opens a `mailto:` link, since a browser with no email app does nothing when one is clicked. It MUST instead offer "Copy email address", which copies the address to the clipboard and then reads "Copied." for a few seconds. When the copy fails, the button MUST say so and name the address.

## LAND-014 Third party notices

The site MUST give visitors the license notices for the third party material it sends them, so that every copy a browser downloads has the copyright and license text those licenses require.

- Every build of the site MUST write `third-party-licenses.txt` at the site root. It MUST list every npm package that has code in the JavaScript the build writes, with its name, version, license and the full license text, and the fonts and other assets the site embeds, such as Excalifont (OFL-1.1) in the security diagram. Packages used only to build, test or serve the site MUST be left out, and so MUST the project's own packages.
- The build MUST fail when a package in the file has no license, a license outside the allowed list, or no license text. The allowed licenses are MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC, 0BSD, Zlib, Unlicense, OFL-1.1 and CC0-1.0; for a package that offers a choice (`MIT OR GPL-3.0`) one allowed option is enough. A package whose own files leave out its license or its text MAY be fixed by naming it in the build config with the missing piece.
- The build MUST also include the web app's notices (WEB-075), made by building the web app, as `web-app-third-party-licenses.txt`, and MUST fail when they are not available.
- The page `/licenses`, called "Third party licenses", MUST say in one sentence what the notices are and show the contents of both files as preformatted text, the website's under the heading "Website" and the web app's under "Web app". It MUST link to each raw file for visitors without JavaScript. The footer MUST link to the page with the text "Third party licenses". The page MUST be in the sitemap.

## LAND-015 Holding content back for a release

The production site MUST NOT show help or blog content that describes a release before that release is the stable one. The staging site and local development builds MUST show all of it.

- A help page or blog post MAY set `release: "X.Y.Z"` in its frontmatter. While X.Y.Z is later than the stable version, the production site MUST leave the page out of its navigation, help index, topic pages, blog list, home page, search and sitemap, and MUST NOT build a route for it.
- A help page or blog post MAY wrap text in `:::release{version="X.Y.Z"}` or `:::until{version="X.Y.Z"}`. The production site MUST show `release` text only once X.Y.Z is stable and `until` text only before that. The staging site MUST show `release` text and MUST NOT show `until` text. Other uses of `:` in text MUST render unchanged.
- The stable version MUST come from the release data the build prepared, and versions MUST be compared as numbers, so 0.1.10 is later than 0.1.9. A production build that needs the stable version and has none MUST fail.
- A production build MUST fail, naming both files, when a page it shows links to a page it holds back.
- A script MUST remove the markers of every version up to a given one, keeping the text that is now current, so the pages stay readable after the release.
