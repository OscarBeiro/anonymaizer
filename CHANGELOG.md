# Changelog
<!-- changelog-format: 2 -->

## [Unreleased]

_Working version: 0.19.0-dev._

### Features

- New TICGAL look: a new logo, TICGAL blue colours, and new fonts for headings and text.
- Better detection in Galician documents: whole street addresses, later mentions of a person and names after a greeting or title are now hidden.
- New "Language & region" step that suggests which languages and countries to look for in your document.
- Support for documents in Portuguese, Catalan and Basque.
- Portuguese tax numbers, citizen card numbers, phone numbers and addresses are now detected.
- On the hosted site you can choose between AI models after seeing the download size.
- Local AI detection now runs on documents longer than 100,000 characters, up to the same 2,000,000-character limit as the built-in detectors.

### Bugs

- Stop hiding departments, schools, health centres, courts, banks, laws and document headings as if they were people.
- Rejoin words split across lines in PDFs so the end of a hyphenated name is no longer left visible.
- The local AI detection now reads the whole document instead of only its beginning.
- Your document and custom rules are saved in the browser again, so reloading the page no longer loses them.
- Merging two entries in the review list no longer makes one of them visible again in the sanitized text.
- The restored text no longer loads images or other remote content from an AI reply.
- Local and portable copies can import an AI model package again, and the imported multilingual model now loads instead of failing silently.
- The portable version and local copies no longer offer the AI model download, which needs the internet.
- Saved web pages highlight placeholders in the TICGAL blue instead of the old purple.

## 0.18.6 — 2026-11-01

### Bugs

- Update bundled libraries to fix known security vulnerabilities.
- Reject `.eml` files that contain no email headers instead of importing them as plain text.

## 0.18.5 — 2026-10-13

### Features

- Use model location predictions and add default offline detection for common cities, regions and countries.
- Detect Spanish postal address fragments and EU VAT/company tax identifiers.

### Bugs

- Refresh sanitised output after local model loading, document edits and file imports.

## 0.18.4 — 2026-10-12

### Bugs

- Add spacing between the dark-mode toggle and adjacent app header controls.

## 0.18.3 — 2026-10-12

### Bugs

- Remove a vulnerable build dependency from the portable build.
