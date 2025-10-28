const express = require('express');
const axios = require('axios');
const cheerio = require('cheerio');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const archiver = require('archiver');
const { request, gql } = require('graphql-request');

const app = express();
const PORT = 3000;

// Middleware
app.use(cors());
app.use(express.json());

// Base URL for sailmg.com
const BASE_URL = 'https://www.sailmg.com/content/';
const ANILIST_API = 'https://graphql.anilist.co';

// GraphQL Queries
const SEARCH_MANGA_BY_ID = gql`
  query ($id: Int) {
    Media(id: $id, type: MANGA) {
      id
      title {
        romaji
        english
        native
      }
      description
      coverImage {
        large
        extraLarge
      }
      bannerImage
      genres
      tags {
        name
      }
      averageScore
      popularity
      status
      chapters
      volumes
      startDate {
        year
        month
        day
      }
      endDate {
        year
        month
        day
      }
      synonyms
      siteUrl
    }
  }
`;

const SEARCH_MANGA_BY_TITLE = gql`
  query ($search: String) {
    Media(search: $search, type: MANGA) {
      id
      title {
        romaji
        english
        native
      }
      description
      coverImage {
        large
        extraLarge
      }
      bannerImage
      genres
      tags {
        name
      }
      averageScore
      popularity
      status
      chapters
      volumes
      startDate {
        year
        month
        day
      }
      endDate {
        year
        month
        day
      }
      synonyms
      siteUrl
    }
  }
`;
app.use(cors());

app.use(cors({
  origin: '*',  // Explicitly allow all origins
  methods: ['GET', 'POST', 'PUT', 'DELETE'],  // Allow all common methods
  credentials: true  // If you need cookies/auth headers
}));
// Function to get manga from AniList by ID
async function getAniListManga(mangaId) {
  try {
    const data = await request(ANILIST_API, SEARCH_MANGA_BY_ID, { 
      id: parseInt(mangaId) 
    });
    return data.Media;
  } catch (error) {
    console.error('Error fetching from AniList:', error);
    return null;
  }
}

// Function to search AniList by title
async function searchAniList(mangaTitle) {
  try {
    const data = await request(ANILIST_API, SEARCH_MANGA_BY_TITLE, { 
      search: mangaTitle 
    });
    return data.Media;
  } catch (error) {
    console.error('Error searching AniList:', error);
    return null;
  }
}

// Function to convert manga title to sailmg slug
function titleToSlug(title) {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '') // Remove special characters
    .replace(/\s+/g, '-') // Replace spaces with hyphens
    .replace(/-+/g, '-') // Replace multiple hyphens with single
    .trim();
}

// Function to generate possible slug variations
function generateSlugVariations(anilistData) {
  const variations = new Set();
  
  // Add romaji title variations
  if (anilistData.title.romaji) {
    variations.add(titleToSlug(anilistData.title.romaji));
  }
  
  // Add english title variations
  if (anilistData.title.english) {
    variations.add(titleToSlug(anilistData.title.english));
  }
  
  // Add native title (if it's romanized)
  if (anilistData.title.native) {
    variations.add(titleToSlug(anilistData.title.native));
  }
  
  // Add synonyms
  if (anilistData.synonyms && anilistData.synonyms.length > 0) {
    anilistData.synonyms.forEach(synonym => {
      variations.add(titleToSlug(synonym));
    });
  }
  
  return Array.from(variations);
}

// Helper function to construct URL from chapterId
function getChapterUrl(chapterId) {
  return `${BASE_URL}${chapterId}`;
}

// Function to scrape chapters from a single page
async function scrapeChaptersFromPage(url, mangaSlug) {
  const response = await axios.get(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Referer': 'https://www.sailmg.com/',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8'
    }
  });

  const $ = cheerio.load(response.data);
  const chapters = [];
  
  // Create a pattern to match (e.g., "chainsaw" or "chainsaw-man")
  const mangaPattern = mangaSlug.toLowerCase().replace(/-/g, '');

  // Find all chapter links
  $('.chapter-item, .chapter, a[href*="/content/"]').each((i, elem) => {
    const href = $(elem).attr('href');
    const text = $(elem).text().trim();
    
    if (href && text && href.includes('/content/') && !href.includes('?')) {
      // Check if href contains the manga name followed by a number or chapter
      const hrefLower = href.toLowerCase().replace(/-/g, '');
      const titleLower = text.toLowerCase().replace(/\s+/g, '');
      
      // Match only if the title starts with the manga name pattern
      if (titleLower.includes(mangaPattern) && /\d+/.test(text)) {
        const fullUrl = href.startsWith('http') ? href : `https://www.sailmg.com${href}`;
        // Extract chapterId from href
        const chapterId = href.split('/content/')[1]?.split('?')[0] || '';
        
        chapters.push({
          title: text,
          chapterId: chapterId,
          url: fullUrl,
          href: href
        });
      }
    }
  });

  // Check for pagination links
  const paginationInfo = {
    hasNext: false,
    nextPageNumber: null,
    paginationSelectors: []
  };

  // Try multiple pagination selectors
  const nextSelectors = [
    'a.pager-next',
    '.pager__item--next a',
    'a[rel="next"]',
    '.pager-item.next a',
    'li.next a',
    '.pagination .next a',
    'a:contains("Next")',
    'a:contains("›")',
    'a:contains("»")'
  ];

  for (const selector of nextSelectors) {
    const nextLink = $(selector).first();
    if (nextLink.length > 0) {
      const href = nextLink.attr('href');
      paginationInfo.paginationSelectors.push({ selector, found: true, href });
      if (href) {
        paginationInfo.hasNext = true;
        // Try to extract page number from href
        const pageMatch = href.match(/[?&]page=(\d+)/);
        if (pageMatch) {
          paginationInfo.nextPageNumber = parseInt(pageMatch[1]);
        }
        break;
      }
    }
  }

  return { chapters, paginationInfo, $ };
}

// Function to scrape ALL chapters from all pages
// Find this section in your server.js (around line 200-300)
// and REPLACE the entire scrapeChapterList function with this:

// Function to scrape ALL chapters from all pages - OPTIMIZED VERSION
async function scrapeChapterList(url) {
  try {
    const urlParts = url.split('/');
    const mangaSlug = urlParts[urlParts.length - 1].split('?')[0];
    
    let allChapters = [];
    let currentPage = 0;
    const maxPages = 50; // Reduced from 100
    let consecutiveEmptyPages = 0;

    console.log(`Starting optimized scrape for: ${mangaSlug}`);

    // Scrape first page
    const firstPageResult = await scrapeChaptersFromPage(url, mangaSlug);
    allChapters = firstPageResult.chapters;

    if (allChapters.length === 0) {
      console.log('No chapters found on first page');
      return [];
    }

    console.log(`Page 0: ${allChapters.length} chapters`);

    // If no pagination detected, return early (single page)
    if (!firstPageResult.paginationInfo.hasNext) {
      console.log('No pagination detected - single page listing');
      return allChapters;
    }

    // Continue with remaining pages
    currentPage = 1;

    while (currentPage < maxPages && consecutiveEmptyPages < 2) {
      const pageUrl = `${url}?page=${currentPage}`;
      
      try {
        const { chapters, paginationInfo } = await scrapeChaptersFromPage(pageUrl, mangaSlug);
        
        if (chapters.length === 0) {
          consecutiveEmptyPages++;
          console.log(`Page ${currentPage}: No chapters found (${consecutiveEmptyPages}/2)`);
          
          // Stop if we hit 2 empty pages
          if (consecutiveEmptyPages >= 2) {
            console.log('Stopping due to consecutive empty pages');
            break;
          }
        } else {
          consecutiveEmptyPages = 0;
          allChapters = allChapters.concat(chapters);
          console.log(`Page ${currentPage}: ${chapters.length} chapters (Total: ${allChapters.length})`);
        }

        // Stop if no next page indicator
        if (!paginationInfo.hasNext) {
          console.log('No next page indicator, stopping');
          break;
        }

        currentPage++;
        
        // REDUCED DELAY from 500ms to 150ms (3x faster!)
        await new Promise(resolve => setTimeout(resolve, 150));
        
      } catch (pageError) {
        console.log(`Error on page ${currentPage}: ${pageError.message}`);
        consecutiveEmptyPages++;
        
        if (consecutiveEmptyPages >= 2) {
          break;
        }
        currentPage++;
      }
    }

    console.log(`Finished scraping. Total chapters found: ${allChapters.length}`);
    return allChapters;
  } catch (error) {
    throw new Error(`Failed to scrape chapter list: ${error.message}`);
  }
}

// OPTIONAL: For MUCH faster scraping, replace the above function with this instead:
// (Scrapes multiple pages simultaneously)

async function scrapeChapterListFast(url) {
  try {
    const urlParts = url.split('/');
    const mangaSlug = urlParts[urlParts.length - 1].split('?')[0];
    
    console.log(`Starting FAST scrape for: ${mangaSlug}`);
    
    // Scrape first page to check if manga exists
    const firstPage = await scrapeChaptersFromPage(url, mangaSlug);
    
    if (firstPage.chapters.length === 0) {
      return [];
    }

    let allChapters = firstPage.chapters;
    console.log(`Page 0: ${allChapters.length} chapters`);

    // If no pagination, return early
    if (!firstPage.paginationInfo.hasNext) {
      console.log('Single page listing');
      return allChapters;
    }

    // Scrape pages 1-19 in parallel (5 at a time)
    const maxConcurrent = 5;
    const maxPages = 20;
    
    for (let startPage = 1; startPage < maxPages; startPage += maxConcurrent) {
      const pagesToScrape = [];
      
      for (let i = 0; i < maxConcurrent && (startPage + i) < maxPages; i++) {
        pagesToScrape.push(startPage + i);
      }
      
      console.log(`Scraping pages ${pagesToScrape.join(', ')} in parallel...`);
      
      const promises = pagesToScrape.map(pageNum =>
        scrapeChaptersFromPage(`${url}?page=${pageNum}`, mangaSlug)
          .then(result => ({ pageNum, ...result }))
          .catch(err => ({ pageNum, chapters: [], error: err.message }))
      );
      
      const results = await Promise.all(promises);
      
      let foundChapters = false;
      results.forEach(result => {
        if (result.chapters.length > 0) {
          allChapters = allChapters.concat(result.chapters);
          foundChapters = true;
          console.log(`Page ${result.pageNum}: ${result.chapters.length} chapters (Total: ${allChapters.length})`);
        }
      });
      
      // Stop if no chapters found in this batch
      if (!foundChapters) {
        console.log('No more chapters found, stopping');
        break;
      }
      
      // Brief pause between batches
      await new Promise(resolve => setTimeout(resolve, 300));
    }
    
    console.log(`Total chapters: ${allChapters.length}`);
    return allChapters;
  } catch (error) {
    throw new Error(`Failed to scrape chapter list: ${error.message}`);
  }
}

// TO USE THE FAST VERSION:
// In your /chapters and /chapters-by-slug endpoints, change:
//   const chapters = await scrapeChapterList(targetUrl);
// to:
//   const chapters = await scrapeChapterListFast(targetUrl);
// Function to try finding chapters with different slug variations
async function findChaptersWithVariations(slugVariations) {
  for (const slug of slugVariations) {
    try {
      console.log(`Trying slug: ${slug}`);
      const url = getChapterUrl(slug);
      const chapters = await scrapeChapterList(url);
      
      if (chapters.length > 0) {
        console.log(`Success! Found ${chapters.length} chapters with slug: ${slug}`);
        return { chapters, usedSlug: slug };
      }
    } catch (error) {
      console.log(`Failed with slug ${slug}: ${error.message}`);
      continue;
    }
  }
  
  return { chapters: [], usedSlug: null };
}

// Function to scrape manga images
async function scrapeMangaImages(url) {
  try {
    const response = await axios.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Referer': 'https://www.sailmg.com/',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
        'Accept-Encoding': 'gzip, deflate, br'
      }
    });

    const $ = cheerio.load(response.data);
    const images = [];

    // Method 1: Extract from Drupal.settings.showmanga.paths (sailmg.com specific)
    $('script').each((i, elem) => {
      const scriptContent = $(elem).html();
      if (scriptContent && scriptContent.includes('Drupal.settings')) {
        try {
          // Find the Drupal.settings object
          const drupalMatch = scriptContent.match(/jQuery\.extend\(Drupal\.settings,\s*({[\s\S]*?})\);/);
          if (drupalMatch) {
            // Parse the JSON object
            const settingsJson = drupalMatch[1];
            const settings = JSON.parse(settingsJson);
            
            // Check if showmanga paths exist
            if (settings.showmanga && settings.showmanga.paths && Array.isArray(settings.showmanga.paths)) {
              settings.showmanga.paths.forEach((path, idx) => {
                // Filter out non-image entries (like HTML ads)
                if (typeof path === 'string' && path.startsWith('http') && /\.(jpg|jpeg|png|gif|webp)$/i.test(path)) {
                  images.push({
                    index: idx,
                    src: path,
                    source: 'drupal-settings',
                    fullUrl: path
                  });
                }
              });
              
              // If we found images, stop searching
              if (images.length > 0) {
                return false; // break the loop
              }
            }
          }
        } catch (e) {
          // JSON parsing failed, continue to other methods
          console.error('Failed to parse Drupal settings:', e.message);
        }
      }
    });

    // Method 2: Find manga images with 'name' attribute (backup method)
    if (images.length === 0) {
      $('img[name]').each((i, elem) => {
        const src = $(elem).attr('src');
        const name = $(elem).attr('name');
        
        if (src && name && src.includes('/manga/')) {
          const fullUrl = src.startsWith('http') ? src : `https://www.sailmg.com${src}`;
          images.push({
            index: parseInt(name) || images.length,
            src: src,
            name: name,
            source: 'img-tag-with-name',
            fullUrl: fullUrl
          });
        }
      });
    }

    // Method 3: Find images in script tags (general fallback)
    if (images.length === 0) {
      $('script').each((i, elem) => {
        const scriptContent = $(elem).html();
        if (scriptContent) {
          // Look for array patterns
          const arrayMatch = scriptContent.match(/\[[\s\S]*?\]/g);
          if (arrayMatch) {
            arrayMatch.forEach(arr => {
              const urlMatches = arr.match(/["'](https?:\/\/[^"']+?\/manga\/[^"']*?\.(?:jpg|jpeg|png|gif|webp)[^"']*)["']/gi);
              if (urlMatches) {
                urlMatches.forEach(match => {
                  const cleanUrl = match.replace(/['"]/g, '');
                  if (!images.find(img => img.fullUrl === cleanUrl)) {
                    images.push({
                      index: images.length,
                      src: cleanUrl,
                      source: 'script-array',
                      fullUrl: cleanUrl
                    });
                  }
                });
              }
            });
          }
        }
      });
    }

    // Reindex to ensure sequential ordering
    images.forEach((img, idx) => {
      img.index = idx;
    });

    return images;
  } catch (error) {
    throw new Error(`Scraping failed: ${error.message}`);
  }
}

// Function to download image to buffer
async function downloadImageToBuffer(imageUrl) {
  try {
    const response = await axios.get(imageUrl, {
      responseType: 'arraybuffer',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Referer': 'https://www.sailmg.com/'
      },
      timeout: 30000
    });

    return response.data;
  } catch (error) {
    console.error(`Failed to download ${imageUrl}:`, error.message);
    return null;
  }
}

// Function to download image to file (server-side)
async function downloadImage(imageUrl, outputPath) {
  try {
    const response = await axios.get(imageUrl, {
      responseType: 'arraybuffer',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Referer': 'https://www.sailmg.com/'
      },
      timeout: 30000
    });

    fs.writeFileSync(outputPath, response.data);
    return true;
  } catch (error) {
    console.error(`Failed to download ${imageUrl}:`, error.message);
    return false;
  }
}

// Routes

// Home route
app.get('/', (req, res) => {
  res.json({
    message: 'Manga Scraper API - Enhanced with AniList Integration',
    endpoints: {
      'GET /chapters': '📚 Get chapter list from AniList ID or manga slug',
      'GET /download': '🔥 Download all images as ZIP',
      'GET /read': '📖 Read manga images (JSON response)',
      'GET /download-server': '💾 Download to server folder',
      'GET /debug': '🔍 Get raw HTML for debugging',
      'GET /anilist': '🔍 Search AniList by title'
    },
    example: {
      chaptersById: '/chapters?mangaId=21 (AniList ID)',
      chaptersBySlug: '/chapters?mangaId=one-piece (sailmg slug)',
      anilistSearch: '/anilist?title=one piece',
      download: '/download?chapterId=kingdom-854',
      read: '/read?chapterId=kingdom-854'
    }
  });
});

// Get chapter list - Enhanced with AniList support
app.get('/chapters', async (req, res) => {
  const { mangaId, url } = req.query;
  
  if (!mangaId && !url) {
    return res.status(400).json({ 
      error: 'mangaId or url parameter is required',
      examples: [
        '/chapters?mangaId=21 (AniList ID)',
        '/chapters?mangaId=one-piece (sailmg slug)'
      ]
    });
  }

  try {
    let anilistData = null;
    let chapters = [];
    let usedSlug = null;
    
    // Check if mangaId is a number (AniList ID) or string (sailmg slug)
    const isAniListId = mangaId && /^\d+$/.test(mangaId);
    
    if (isAniListId) {
      // Fetch from AniList
      console.log(`Fetching manga info from AniList ID: ${mangaId}`);
      anilistData = await getAniListManga(mangaId);
      
      if (!anilistData) {
        return res.status(404).json({
          success: false,
          error: 'Manga not found on AniList'
        });
      }
      
      // Generate slug variations and try to find chapters
      const slugVariations = generateSlugVariations(anilistData);
      console.log(`Generated slug variations: ${slugVariations.join(', ')}`);
      
      const result = await findChaptersWithVariations(slugVariations);
      chapters = result.chapters;
      usedSlug = result.usedSlug;
      
    } else {
      // Use direct slug or URL
      const targetUrl = url || getChapterUrl(mangaId);
      chapters = await scrapeChapterList(targetUrl);
      usedSlug = mangaId || targetUrl.split('/').pop();
    }
    
    res.json({
      success: true,
      anilist: anilistData,
      sailmg: {
        slug: usedSlug,
        chapterCount: chapters.length,
        chapters: chapters
      },
      note: chapters.length === 0 ? 'No chapters found. The manga might not be available on sailmg.com' : null
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// Search AniList by title
app.get('/anilist', async (req, res) => {
  const { title } = req.query;
  
  if (!title) {
    return res.status(400).json({ 
      error: 'title parameter is required. Example: /anilist?title=one piece' 
    });
  }

  try {
    const manga = await searchAniList(title);
    
    if (!manga) {
      return res.status(404).json({
        success: false,
        message: 'Manga not found on AniList'
      });
    }
    
    res.json({
      success: true,
      manga: manga,
      suggestedSlugs: generateSlugVariations(manga)
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// Download as ZIP file (now using chapterId)
app.get('/download', async (req, res) => {
  const { chapterId, url } = req.query;
  
  // Support both chapterId and url (for backward compatibility)
  let targetUrl;
  let chapterName;
  
  if (chapterId) {
    targetUrl = getChapterUrl(chapterId);
    chapterName = chapterId;
  } else if (url) {
    targetUrl = url;
    const urlParts = url.split('/');
    chapterName = urlParts[urlParts.length - 1] || 'manga-chapter';
  } else {
    return res.status(400).json({ 
      error: 'chapterId parameter is required. Example: /download?chapterId=kingdom-854' 
    });
  }

  try {
    console.log(`Starting download for: ${targetUrl}`);
    const images = await scrapeMangaImages(targetUrl);
    
    if (images.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'No images found. Try the /debug endpoint to see Drupal settings.'
      });
    }

    console.log(`Found ${images.length} images, creating ZIP...`);

    const zipFilename = `${chapterName}.zip`;

    // Set response headers for file download
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${zipFilename}"`);

    // Create archive
    const archive = archiver('zip', {
      zlib: { level: 9 } // Maximum compression
    });

    // Handle archive errors
    archive.on('error', (err) => {
      console.error('Archive error:', err);
      if (!res.headersSent) {
        res.status(500).json({ error: err.message });
      }
    });

    // Pipe archive to response
    archive.pipe(res);

    // Download and add each image to the archive
    for (let i = 0; i < images.length; i++) {
      const img = images[i];
      const filename = `${chapterName}/page_${String(i + 1).padStart(3, '0')}${path.extname(img.fullUrl) || '.jpg'}`;
      
      console.log(`Downloading ${i + 1}/${images.length}: ${filename}`);
      
      const imageBuffer = await downloadImageToBuffer(img.fullUrl);
      
      if (imageBuffer) {
        archive.append(imageBuffer, { name: filename });
      } else {
        console.error(`Failed to download image ${i + 1}`);
      }

      // Small delay to avoid overwhelming the server
      await new Promise(resolve => setTimeout(resolve, 300));
    }

    // Finalize the archive
    await archive.finalize();
    console.log('ZIP download complete!');

  } catch (error) {
    console.error('Download error:', error);
    
    // Check if headers were already sent
    if (!res.headersSent) {
      res.status(500).json({
        success: false,
        error: error.message
      });
    }
  }
});

// Read manga images (renamed from /scrape)
app.get('/read', async (req, res) => {
  const { chapterId, url } = req.query;
  
  // Support both chapterId and url (for backward compatibility)
  let targetUrl;
  if (chapterId) {
    targetUrl = getChapterUrl(chapterId);
  } else if (url) {
    targetUrl = url;
  } else {
    return res.status(400).json({ 
      error: 'chapterId parameter is required. Example: /read?chapterId=kingdom-854' 
    });
  }

  try {
    const images = await scrapeMangaImages(targetUrl);
    
    res.json({
      success: true,
      chapterId: chapterId || targetUrl.split('/').pop(),
      count: images.length,
      images: images,
      tip: images.length === 0 ? 'Try the /debug endpoint to see the raw HTML and Drupal settings' : null
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// Download to server folder (updated to use chapterId)
app.get('/download-server', async (req, res) => {
  const { chapterId, url } = req.query;
  
  // Support both chapterId and url (for backward compatibility)
  let targetUrl;
  let chapterName;
  
  if (chapterId) {
    targetUrl = getChapterUrl(chapterId);
    chapterName = chapterId;
  } else if (url) {
    targetUrl = url;
    const urlParts = url.split('/');
    chapterName = urlParts[urlParts.length - 1] || 'manga-chapter';
  } else {
    return res.status(400).json({ 
      error: 'chapterId parameter is required. Example: /download-server?chapterId=kingdom-854' 
    });
  }

  try {
    const images = await scrapeMangaImages(targetUrl);
    
    if (images.length === 0) {
      return res.json({
        success: false,
        message: 'No images found. Try the /debug endpoint to see Drupal settings.',
        totalImages: 0
      });
    }

    const outputDir = path.join('./downloads', chapterName);

    // Create directory if it doesn't exist
    if (!fs.existsSync(outputDir)) {
      fs.mkdirSync(outputDir, { recursive: true });
    }

    const downloadResults = [];

    for (let i = 0; i < images.length; i++) {
      const img = images[i];
      const filename = `page_${String(i + 1).padStart(3, '0')}${path.extname(img.fullUrl) || '.jpg'}`;
      const filepath = path.join(outputDir, filename);
      
      console.log(`Downloading ${i + 1}/${images.length}: ${img.fullUrl}`);
      const success = await downloadImage(img.fullUrl, filepath);
      
      downloadResults.push({
        index: i + 1,
        url: img.fullUrl,
        saved: success,
        path: success ? filepath : null
      });

      // Small delay to avoid overwhelming the server
      await new Promise(resolve => setTimeout(resolve, 500));
    }

    res.json({
      success: true,
      chapterId: chapterName,
      folder: outputDir,
      totalImages: images.length,
      downloaded: downloadResults.filter(r => r.saved).length,
      failed: downloadResults.filter(r => !r.saved).length,
      results: downloadResults
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// Debug endpoint (updated to use chapterId)
app.get('/debug', async (req, res) => {
  const { chapterId, url } = req.query;
  
  // Support both chapterId and url (for backward compatibility)
  let targetUrl;
  if (chapterId) {
    targetUrl = getChapterUrl(chapterId);
  } else if (url) {
    targetUrl = url;
  } else {
    return res.status(400).json({ 
      error: 'chapterId parameter is required. Example: /debug?chapterId=kingdom-854' 
    });
  }

  try {
    const response = await axios.get(targetUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Referer': 'https://www.sailmg.com/'
      }
    });

    const $ = cheerio.load(response.data);
    
    // Extract Drupal settings
    let drupalSettings = null;
    $('script').each((i, elem) => {
      const scriptContent = $(elem).html();
      if (scriptContent && scriptContent.includes('Drupal.settings')) {
        const drupalMatch = scriptContent.match(/jQuery\.extend\(Drupal\.settings,\s*({[\s\S]*?})\);/);
        if (drupalMatch) {
          try {
            drupalSettings = JSON.parse(drupalMatch[1]);
          } catch (e) {
            drupalSettings = { error: 'Failed to parse', raw: drupalMatch[1].substring(0, 500) };
          }
        }
      }
    });

    const imgTags = [];
    $('img').each((i, elem) => {
      imgTags.push({
        src: $(elem).attr('src'),
        name: $(elem).attr('name'),
        alt: $(elem).attr('alt'),
        class: $(elem).attr('class')
      });
    });

    res.json({
      success: true,
      chapterId: chapterId || targetUrl.split('/').pop(),
      url: targetUrl,
      htmlLength: response.data.length,
      drupalSettings: drupalSettings,
      mangaPaths: drupalSettings?.showmanga?.paths || null,
      imgTags: imgTags,
      scriptCount: $('script').length
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// Legacy /scrape endpoint (redirects to /read for backward compatibility)
app.get('/scrape', async (req, res) => {
  const { url } = req.query;
  
  if (url) {
    const urlParts = url.split('/');
    const chapterId = urlParts[urlParts.length - 1];
    return res.redirect(`/read?chapterId=${chapterId}`);
  }
  
  return res.status(400).json({ 
    error: 'This endpoint is deprecated. Please use /read?chapterId=kingdom-854 instead' 
  });
});

// Start server
app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
  console.log(`\n🎯 AniList Integration:`);
  console.log(`   http://localhost:${PORT}/chapters?mangaId=21 (One Piece by AniList ID)`);
  console.log(`   http://localhost:${PORT}/anilist?title=one piece`);
  console.log(`\n📚 Traditional endpoints:`);
  console.log(`   http://localhost:${PORT}/chapters?mangaId=one-piece`);
  console.log(`📦 Download as ZIP: http://localhost:${PORT}/download?chapterId=kingdom-854`);
  console.log(`📖 Read chapter: http://localhost:${PORT}/read?chapterId=kingdom-854`);
  console.log(`💾 Save to server: http://localhost:${PORT}/download-server?chapterId=kingdom-854`);
  console.log(`🔍 Debug: http://localhost:${PORT}/debug?chapterId=kingdom-854`);
});

module.exports = app;