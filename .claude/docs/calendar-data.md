# Calendar data (`assets/data/calendar/`)

The dates that the calendar generators show, for 2020 to 2036, in JSON files that the pages load. There is no generator script in the repository: the files were made outside it, and the commit that added each one says how. The Spanish files (`.es.json`) hold the same dates with the names in Spanish.

- **Public holidays** (`civil-holidays.json`): the `date-holidays` package (77da15fb).
- **Christian and Islamic dates** (`religious-dates.json`): see below.
- **Jewish dates** (`jewish-full*.json`, `hebrew-per-day*.json`, `parasha*.json`, `yomtov-*.json`): `@hebcal/core` (723b1dfb, 3e863ae5, c096e919, 151f3bd8). The pages read these, not the "jewish" part of `religious-dates.json`.
- **Cities** (`cities.json`): `geonamescache` (3e863ae5, 9c9db48c).

## Christian dates (the "christian" part)

Epiphany on January 6, All Saints' Day on November 1 and Christmas on December 25, always. The rest are counted from the western Easter: Ash Wednesday 46 days before, Palm Sunday 7, Good Friday 2, and Pentecost 49 after.

- **Never a substitute day.** When December 25 falls on a weekend, `civil-holidays.json` rightly has the United States' day off on another date, but the feast doesn't move. The first version had December 24, that day off, in 2021, 2027 and 2032 (corrected 2027-01-01).

## Islamic dates (the "islamic" part)

The beginning of Ramadan (1 Ramadan), Eid al-Fitr (1 Shawwal), Eid al-Adha (10 Dhu al-Hijja) and the Islamic New Year (1 Muharram) in the **Umm al-Qura calendar**: every date in the file equals what the `hijridate` Python package (2.3.0) gives (checked 2027-01-01). The page says that they can vary by a day.

- **The same date can come twice in a year**, because the Islamic year is about 11 days shorter. From 2020 to 2036 that is Ramadan in 2030 (January 5 and December 26) and Eid al-Fitr in 2033 (January 2 and December 23); they were missing until 2027-01-01. Check for it when adding a year.
- Node's own Umm al-Qura table (`Intl`, ICU 78.3) gives 9 of these dates a day later, all after 2029. The file keeps `hijridate`'s.

## Hindu dates (the "hindu" part of `religious-dates.json` and `.es.json`, added 2027-01-01)

Three a year, in date order: "Holi", "Navratri begins" ("Comienzo de Navratri") and "Diwali".

- **Convention: India**, with New Delhi as the place, as the sources do. Holi is the day of colours (Dhulandi, Rangwali Holi), the day after the Holika Dahan bonfire. Navratri is the first day of Sharad Navratri, the autumn one (Ghatasthapana). Diwali is the main day, Lakshmi Puja. Other countries and some Indian states keep a day before or after.
- **Rule:** each date comes from published lists, never from memory or a formula, and is given by at least two independent ones. If they disagree, the date that most of them give for India is used.
- **Sources read on 2027-01-01**, one page per year for New Delhi unless said otherwise:
  - Holi: AstroSage (`panchang.astrosage.com/festival/holi/holi-festival?date=YEAR`) and mPanchang (`mpanchang.com/festivals/holi/?year=YEAR`), every year; QPP Studio's list (`qppstudio.net`, "Holi Phagwa") for 2027 to 2036. No disagreement.
  - Navratri: AstroSage (`/festival/navratri?date=YEAR`) and Hindu Calculator (`hinducalculator.com/shardiya-navratri/YEAR/`), every year. No disagreement.
  - Diwali: Hindu Calculator (`/diwali-calendar/YEAR/`) and AstroSage (`/festival/diwali/?date=YEAR`), every year; mPanchang (`/festivals/diwali/?year=YEAR`), every year but 2031, when it answered for another city; Testbook's list for 2023 to 2036.
- **Disagreements, all on Diwali:** 2024 is October 31 and 2025 is October 20 in the Government of India's holiday memorandums (read at staffnews.in), mPanchang and Hindu Calculator; AstroSage and Testbook give the day after. 2036 is October 18 in AstroSage, mPanchang and Hindu Calculator; Testbook gives October 19.
- **Tests:** `scripts/tests/calendar_dates.test.mjs` holds the 51 dates and checks both files; the smoke case "Calendar generator (Hindu dates)" checks the preview and the PDF. To correct a date or add a year, change both JSON files, the test and this page together. The same test file covers the Christian dates (against a computed Easter) and the Islamic ones, and the smoke case "Calendar generator (Islamic dates, twice in a year)" shows 2030 and 2033.
