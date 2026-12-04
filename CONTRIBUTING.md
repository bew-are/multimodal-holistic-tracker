# Contributing to MHT

Thank you for your interest in the Multimodal Holistic Tracker.

## Reporting problems and asking for help

Open an issue on GitHub: <https://github.com/bew-are/multimodal-holistic-tracker/issues>. Please include
- your operating system and browser version,
- the camera and sensors selected in Setup,
- what you expected and what happened,
- any message shown by the tracker (SENSOR STATUS) or in the browser console.

Feature requests and questions about using MHT in a piece or a study are welcome as issues too.

## Proposing changes

1. Fork the repository and create a branch for your change.
2. Keep each change focused; explain in the pull request what it changes and why.
3. Run the tests before opening the pull request:

   ```bash
   npm test
   ```

   If you change a formula that exists both in the tracker (`tracker.html`) and in the Max package (`max_package/MHT Tracker/javascript`), change both: the tests compare them value by value.
4. New sensors: add their card to Setup, describe how to connect them in **HOW TO CONNECT**, and document their Max messages in the README.

By contributing you agree that your contribution is released under the GNU General Public License v3.0 or later.

## Code of conduct

Be respectful and constructive. Harassment or discriminatory behaviour is not accepted in issues, pull requests or any other project space.
