# Changelog

## 1.1.0 — 2026-12-20

### Changed

- Renamed the bundle from the internal A3-only prototype (`@local/dsh-a3-a4-splitter`) to the general **Office Workbench** package (`dsh-office-workbench`).
- Split the registration layer, tool descriptors, shared Office runtime, and capability scripts so future Word and Excel tools can be added through the tool catalog without changing the entry point.
- The model-facing tool is now `office_a3_to_a4_split`; the human command `/a3toa4` is unchanged.
- Word documents are now always exported through desktop Word first to preserve its authoritative layout; Office Kit is only a fallback.

### Added

- Shared `OfficeRuntime` for Python/Word/Office Kit execution, single-sheet PDF previews, temp directories, and output bounds metadata.
- Architecture, extension, and release documentation; smoke tests; MIT license; public repository metadata.

## 1.0.0

- Initial local prototype: split A3 landscape two-column worksheets into A4 portrait print pages without reflowing vector content.
