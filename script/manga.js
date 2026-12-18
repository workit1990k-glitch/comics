// fetch-anilist-manga.js
const fs = require('fs');
const { default: fetch } = require('node-fetch');

// Year range: 1970 to 2026 inclusive
const START_YEAR = 1970;
const END_YEAR = 2026;
const perPage = 50;
const outputFile = `data/manga-kr-${START_YEAR}-${END_YEAR}.json`;

async function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

async function fetchMangaByYear(page, dateGreater, dateLesser) {
    const query = `
        query ($page: Int, $perPage: Int, $dateGreater: FuzzyDateInt, $dateLesser: FuzzyDateInt) {
          Page(page: $page, perPage: $perPage) {
            pageInfo { hasNextPage }
            media(
              type: MANGA
              countryOfOrigin: "KR"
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
            }
          }
        }
    `;

    const variables = {
        page: page,
        perPage: perPage,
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
    // Ensure data directory exists
    if (!fs.existsSync('data')) {
        fs.mkdirSync('data', { recursive: true });
    }

    let allData = [];
    let failedSegments = [];

    for (let year = START_YEAR; year <= END_YEAR; year++) {
        const dateGreater = year * 10000;        // e.g. 20200000
        const dateLesser = (year + 1) * 10000;   // e.g. 20210000

        console.log(`\n=== Fetching year ${year} (${dateGreater} - ${dateLesser}) ===`);

        let page = 1;
        let hasNext = true;
        let yearTotal = 0;

        while (hasNext) {
            console.log(`  Year ${year}, page ${page}...`);

            try {
                const result = await fetchMangaByYear(page, dateGreater, dateLesser);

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
                break; // Move to next year on error
            }
        }

        // Extra pause between years to keep the sliding window healthy
        console.log(`  Year ${year} complete: ${yearTotal} items. Pausing 5s...`);
        await sleep(5000);
    }

    // Save results
    fs.writeFileSync(outputFile, JSON.stringify(allData, null, 2));
    console.log(`\nData saved to ${outputFile}`);
    console.log(`Total items fetched: ${allData.length}`);
    if (failedSegments.length > 0) {
        console.log(`Failed segments: ${failedSegments.join(', ')}`);
    }
}

main().catch(console.error);
