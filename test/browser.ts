// Starts Playwright’s Chromium. Cloud containers come with one that can be older than Playwright expects; it is used if the right one is missing.
import fs from 'fs'
import path from 'path'
import { chromium } from 'playwright'

const installed = path.join(process.env.PLAYWRIGHT_BROWSERS_PATH ?? '', 'chromium')
const missing = !fs.existsSync(chromium.executablePath())
export const launch = () => chromium.launch(missing && process.env.PLAYWRIGHT_BROWSERS_PATH && fs.existsSync(installed) ? { executablePath: installed } : {})
