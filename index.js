require('dotenv').config();
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const { createClient } = require('@supabase/supabase-js');
const sanitize = require('sanitize-filename');
const cliProgress = require('cli-progress');
const colors = require('colors');

// --- CONFIG ---
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_KEY;
const PREFERRED_LANG = process.env.PREFERRED_LANG || 'ru';
const TARGET_COURSE_ID = process.argv[2]; // Get ID from command line

// --- VALIDATION ---
if (!SUPABASE_URL || !SUPABASE_KEY) {
    console.error(colors.red('Error: Missing credentials in .env file'));
    process.exit(1);
}

if (!TARGET_COURSE_ID) {
    console.error(colors.red('Error: Please provide a Course ID.'));
    console.log('Usage: node index.js <course_id>');
    process.exit(1);
}

// --- INIT SUPABASE ---
const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

// --- HELPER FUNCTIONS ---

// Extract title based on preferred language
const getTitle = (obj) => {
    if (!obj) return 'Untitled';
    if (typeof obj === 'string') return obj;
    // Try preferred, then En, then Ru, then first available key
    return obj[PREFERRED_LANG] || obj['en'] || obj['ru'] || obj[Object.keys(obj)[0]] || 'Untitled';
};

// Get the best video URL from the object
const getVideoUrl = (urls) => {
    if (!urls) return null;
    // Priority: Preferred -> EN -> RU -> UZ
    if (urls[PREFERRED_LANG]?.url) return urls[PREFERRED_LANG].url;
    if (urls['en']?.url) return urls['en'].url;
    if (urls['ru']?.url) return urls['ru'].url;
    if (urls['uz']?.url) return urls['uz'].url;
    return null;
};

// Download function with progress bar
const downloadVideo = async (url, savePath, fileName) => {
    if (fs.existsSync(savePath)) {
        console.log(colors.yellow(`  [SKIP] ${fileName} (Already exists)`));
        return;
    }

    try {
        const writer = fs.createWriteStream(savePath);
        const response = await axios({
            url,
            method: 'GET',
            responseType: 'stream'
        });

        const totalLength = response.headers['content-length'];
        const bar = new cliProgress.SingleBar({
            format: `  ${colors.cyan('{bar}')} {percentage}% | {value}/{total} chunks | ${fileName}`,
            barCompleteChar: '\u2588',
            barIncompleteChar: '\u2591',
            hideCursor: true
        });

        bar.start(parseInt(totalLength) || 100, 0);

        response.data.on('data', (chunk) => bar.increment(chunk.length));
        response.data.pipe(writer);

        return new Promise((resolve, reject) => {
            writer.on('finish', () => {
                bar.stop();
                console.log(colors.green(`  [DONE] ${fileName}`));
                resolve();
            });
            writer.on('error', (err) => {
                bar.stop();
                fs.unlink(savePath, () => {}); // Delete partial file
                console.error(colors.red(`  [ERROR] ${err.message}`));
                reject(err);
            });
        });
    } catch (err) {
        console.error(colors.red(`  [FAILED] Could not connect to video URL: ${err.message}`));
    }
};

// --- MAIN LOGIC ---

const start = async () => {
    console.log(colors.blue(`\n--- Fetching Course ID: ${TARGET_COURSE_ID} ---\n`));

    // 1. Fetch Course Data
    const { data: course, error } = await supabase
        .from('courses')
        .select('*')
        .eq('course_id', TARGET_COURSE_ID)
        .maybeSingle();

    if (error || !course) {
        console.error(colors.red(`Course not found or DB Error: ${error?.message}`));
        return;
    }

    const courseName = sanitize(getTitle(course.title));
    const mainFolder = path.join(__dirname, 'downloads', `${TARGET_COURSE_ID} - ${courseName}`);

    // Create Main Folder
    if (!fs.existsSync(mainFolder)) fs.mkdirSync(mainFolder, { recursive: true });

    console.log(colors.bold(`Course: ${courseName}`));
    console.log(`Sections: ${course.course_content.length}`);

    // 2. Loop Sections
    for (let sIndex = 0; sIndex < course.course_content.length; sIndex++) {
        const section = course.course_content[sIndex];
        const sectionTitle = sanitize(getTitle(section.title));
        
        // Folder Name: "01. Introduction"
        const sectionFolderName = `${(sIndex + 1).toString().padStart(2, '0')}. ${sectionTitle}`;
        const sectionPath = path.join(mainFolder, sectionFolderName);

        if (!fs.existsSync(sectionPath)) fs.mkdirSync(sectionPath);

        console.log(colors.magenta(`\n[Section ${sIndex + 1}/${course.course_content.length}] ${sectionTitle}`));

        // 3. Loop Lessons (Videos Only)
        if (!section.lessons || section.lessons.length === 0) continue;

        for (let lIndex = 0; lIndex < section.lessons.length; lIndex++) {
            const lesson = section.lessons[lIndex];
            const lessonTitle = sanitize(getTitle(lesson.title));
            const videoUrl = getVideoUrl(lesson.video_urls);

            if (!videoUrl) {
                console.log(colors.red(`  [MISSING] No video URL for: ${lessonTitle}`));
                continue;
            }

            // Determine extension (usually mp4, but handles others)
            const ext = path.extname(videoUrl).split('?')[0] || '.mp4';
            
            // File Name: "01. Lesson Name.mp4"
            const fileName = `${(lIndex + 1).toString().padStart(2, '0')}. ${lessonTitle}${ext}`;
            const filePath = path.join(sectionPath, fileName);

            console.log(colors.white(`  Processing: ${fileName}`));
            
            // Download Video
            await downloadVideo(videoUrl, filePath, fileName);
        }
    }

    console.log(colors.rainbow(`\n\nDownload Complete! Check the 'downloads' folder.`));
};

start();