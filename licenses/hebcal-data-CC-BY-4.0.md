# Hebcal.com holiday data

The Israeli Yom Tov dates in [israel-yomtov.json](../src/data/israel-yomtov.json) are provided by [Hebcal.com](https://www.hebcal.com/) with a [Creative Commons Attribution 4.0 International License](https://creativecommons.org/licenses/by/4.0/). See the [API license declaration](https://www.hebcal.com/home/195/jewish-calendar-rest-api).

This project filtered the source responses to Israel holiday items marked `yomtov`, retained only civil dates, and combined and sorted the dates for 2020–2035 inclusive. The exact source queries are embedded in the data file. Regenerate with `node scripts/update-israel-holidays.mjs` and review changes before use. This data is not licensed under the project's Apache-2.0 license, and no Hebcal engine code is included or required by this implementation.

No endorsement by Hebcal.com is implied.
