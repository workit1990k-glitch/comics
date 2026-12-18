// fetch-anilist-media.js
const fs = require('fs');
const { default: fetch } = require('node-fetch');

// CLI: node manga.js <country> <startYear> <endYear> <mediaType>
// e.g.  node manga.js KR 2026 2026 ANIME
const COUNTRY = (process.argv[2] || 'KR').toUpperCase();
const START_YEAR = parseInt(process.argv[3], 10) || 1970;
const END_YEAR   = parseInt(process.argv[4], 10) || 2026;
const MEDIA_TYPE = (process.argv[5] || 'MANGA').toUpperCase();

const VALID_COUNTRIES = ['KR', 'JP', 'CN', 'TW'];
const VALID_TYPES = ['ANIME', 'MANGA'];

if (!VALID_COUNTRIES.includes(COUNTRY)) {
    console.error(`Invalid country "${COUNTRY}". Use one of: ${VALID_COUNTRIES.join(', ')}`);
    process.exit(1);
}
if (isNaN(START_YEAR) || isNaN(END_YEAR) || START_YEAR < 1970 || END_YEAR > 2026 || END_YEAR < START_YEAR) {
    console.error('Invalid year range. Usage: node manga.js <KR|JP|CN|TW> [startYear] [endYear] [ANIME|MANGA]');
    console.error('Example: node manga.js KR 1970 2026 ANIME');
    process.exit(1);
}
if (!VALID_TYPES.includes(MEDIA_TYPE)) {
    console.error(`Invalid media type "${MEDIA_TYPE}". Use ANIME or MANGA.`);
    process.exit(1);
}

const perPage = 50;
const outputFile = `data/${MEDIA_TYPE.toLowerCase()}-${COUNTRY.toLowerCase()}-${START_YEAR}-${END_YEAR}.json`;

async function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

async function fetchMediaByYear(page, dateGreater, dateLesser) {
    const query = `
        query ($page: Int, $perPage: Int, $country: CountryCode, $type: MediaType, $dateGreater: FuzzyDateInt, $dateLesser: FuzzyDateInt) {
          Page(page: $page, perPage: $perPage) {
            pageInfo { hasNextPage }
            media(
              type: $type
              countryOfOrigin: $country
              startDate_greater: $dateGreater
              startDate_lesser: $dateLesser
              sort: ID
            ) {
              id
              title { romaji english native }
              description(asHtml: false)
              status
              genres
              averageScore
              popularity
              isAdult
              synonyms
              startDate { year month day }
              endDate { year month day }
              coverImage { extraLarge large color }
              staff {
                edges {
                  role
                  node { id name { full native } }
                }
              }
              studios {
                edges {
                  isMain
                  node { id name }
                }
              }
              episodes
              duration
              format
              chapters
              volumes
            }
          }
        }
    `;

    const variables = {
        page: page,
        perPage: perPage,
        country: COUNTRY,
        type: MEDIA_TYPE,
        dateGreater: dateGreater,
        dateLesser: dateLesser
    };

    const response = await fetch('https://graphql.anilist.co', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
        },
        body: JSON.stringify({ query, variables })
    });

    if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
    }

    const data = await response.json();
    if (!data.data || !data.data.Page) {
        throw new Error(`Unexpected response: ${JSON.stringify(data.errors || data)}`);
    }

    const pageData = data.data.Page;
    return {
        media: pageData.media,
        hasNextPage: pageData.pageInfo.hasNextPage
    };
}

async function main() {
    if (!fs.existsSync('data')) {
        fs.mkdirSync('data', { recursive: true });
    }

    let allData = [];
    let failedSegments = [];

    console.log(`Media type: ${MEDIA_TYPE}`);
    console.log(`Country: ${COUNTRY}`);
    console.log(`Year range: ${START_YEAR}-${END_YEAR}`);
    console.log(`Output: ${outputFile}`);

    for (let year = START_YEAR; year <= END_YEAR; year++) {
        const dateGreater = year * 10000;        // e.g. 20200000
        const dateLesser = (year + 1) * 10000;   // e.g. 20210000

        console.log(`\n=== Fetching ${COUNTRY} ${MEDIA_TYPE} year ${year} (${dateGreater} - ${dateLesser}) ===`);

        let page = 1;
        let hasNext = true;
        let yearTotal = 0;

        while (hasNext) {
            console.log(`  Year ${year}, page ${page}...`);

            try {
                const result = await fetchMediaByYear(page, dateGreater, dateLesser);

                if (!result.media || result.media.length === 0) {
                    console.log(`  Year ${year} page ${page} returned 0 items, stopping year.`);
                    break;
                }

                allData.push(...result.media);
                yearTotal += result.media.length;
                console.log(`  Got ${result.media.length} items (year total: ${yearTotal}, overall: ${allData.length})`);

                hasNext = result.hasNextPage;
                page++;

                // Throttle: ~30 req/min, safely under AniList's 90 req/min limit
                await sleep(2000);

            } catch (error) {
                console.error(`  FAILED year ${year} page ${page}: ${error.message}`);
                failedSegments.push(`${year}-page${page}`);
                break;
            }
        }

        console.log(`  Year ${year} complete: ${yearTotal} items. Pausing 5s...`);
        await sleep(5000);
    }

    fs.writeFileSync(outputFile, JSON.stringify(allData, null, 2));
    console.log(`\nData saved to ${outputFile}`);
    console.log(`Total items fetched: ${allData.length}`);
    if (failedSegments.length > 0) {
        console.log(`Failed segments: ${failedSegments.join(', ')}`);
    }
}

main().catch(console.error);
