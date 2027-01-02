## [0.4.1]

### Fixed

- In Proton Mail, a label that only holds others is not listed as one. Before, one such label made every read, search, sort and move fail.
- A search in Proton Mail with two places, such as `label:Waiting in:inbox`, is refused. Before, one of the two was left out without a word.
- A chat that may not use the mailbox any more, such as an archived one, no longer keeps another chat from being told of new email. The other one also hears of what came in between.
- After a draft that got no answer, the agent is told that it may have been saved, instead of to try again.

## [0.4.0]

### Added

- A person can allow agents one move between two labels, such as from Waiting to Keep.
- The labels agents may use are ticked in a list from the mailbox instead of typed.

### Changed

- A test run starts fewer servers and shares Roam's builds.

## [0.3.0]

### Added

- New email in Proton Mail is told as soon as Bridge has it.

## [0.2.0]

### Added

- Proton Mail as a second kind of mailbox, through Proton Mail Bridge.
- What it takes to run Bridge beside Roam on a 64-bit ARM computer: `bridge/`.

## [0.1.0]

### Added

- First version.
