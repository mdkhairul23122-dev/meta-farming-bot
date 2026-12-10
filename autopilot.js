import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { config } from './config.js';
import { fetchRealBscUsdtPayouts, formatDateTime, maskWalletAddress, generateRealisticMaskedUsername } from './analyzer.js';
import { formatChannelProofPost, formatProofAmount, getChannelProofButtons, deductFund } from './formatter.js';
import { generateProofImage, getFormattedDateTime } from './imageGenerator.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CONFIG_FILE = path.join(__dirname, 'autopilot_config.json');
const STATS_FILE = path.join(__dirname, 'stats.json');

// Default Autopilot Config
const defaultConfig = {
  enabled: true,         // Auto-post enabled by default
  intervalMinutes: 1,    // Post cycle interval in minutes
  proofsPerCycle: 12,    // Default target proofs per minute
  minProofsPerCycle: 10, // Minimum proofs per minute
  maxProofsPerCycle: 15, // Maximum proofs per minute
  minAmount: 0.1,        // Minimum USDT amount (never below 0.1$)
  maxAmount: 20.0        // Maximum USDT amount (up to 20.0$)
};

let currentConfig = { ...defaultConfig };

// Load config from disk
function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      currentConfig = { ...defaultConfig, ...JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8')) };
    }
  } catch (err) {
    console.error('Error loading autopilot config:', err);
  }
  return currentConfig;
}

// Save config to disk
export function saveConfig(newConfig) {
  currentConfig = { ...currentConfig, ...newConfig };
  try {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(currentConfig, null, 2), 'utf-8');
  } catch (err) {
    console.error('Error saving autopilot config:', err);
  }
  return currentConfig;
}

// Update stats
function recordStats(amount, token = 'USDT') {
  try {
    let stats = { totalProofs: 0, totalUsdt: 0, totalBnb: 0, lastPostTime: null };
    if (fs.existsSync(STATS_FILE)) {
      stats = JSON.parse(fs.readFileSync(STATS_FILE, 'utf-8'));
    }
    stats.totalProofs = (stats.totalProofs || 0) + 1;
    const num = parseFloat(String(amount).replace(/,/g, '')) || 0;
    stats.totalUsdt = (stats.totalUsdt || 0) + num;
    stats.lastPostTime = new Date().toLocaleString('en-US', { timeZone: 'Asia/Dhaka' }) + ' (UTC+6)';
    fs.writeFileSync(STATS_FILE, JSON.stringify(stats, null, 2), 'utf-8');
  } catch (err) {
    console.error('Error saving stats:', err);
  }
}

let timer = null;
let telegramBot = null;
let isCycleRunning = false;

/**
 * Execute one cycle of fetching and sharing 3 to 4 real BSC proofs
 */
export async function runProofCycle(telegram, requestedCount = null) {
  if (isCycleRunning) {
    console.log('⏳ A proof cycle is already running, skipping overlapping cycle.');
    return { success: false, reason: 'Already running' };
  }

  isCycleRunning = true;
  const cycleStartMs = Date.now();
  const cfg = loadConfig();
  let count;
  if (requestedCount) {
    count = requestedCount;
  } else if (cfg.minProofsPerCycle && cfg.maxProofsPerCycle && cfg.maxProofsPerCycle >= cfg.minProofsPerCycle) {
    count = Math.floor(Math.random() * (cfg.maxProofsPerCycle - cfg.minProofsPerCycle + 1)) + cfg.minProofsPerCycle;
  } else {
    count = cfg.proofsPerCycle || 12;
  }

  console.log(`\n🔍 [AUTOPILOT] Analyzing BSC blockchain for ${count} real USDT payouts...`);

  try {
    const realPayouts = await fetchRealBscUsdtPayouts(count, cfg.minAmount, cfg.maxAmount);

    if (!realPayouts || realPayouts.length === 0) {
      console.log('⚠️ [AUTOPILOT] No matching USDT payouts found in the last few blocks, will retry next cycle.');
      return { success: false, count: 0 };
    }

    console.log(`✅ [AUTOPILOT] Found ${realPayouts.length} verified on-chain payouts! Broadcasting to ${config.channelUsername}...`);

    const cycleWindowMs = Math.max(1, cfg.intervalMinutes || 1) * 60 * 1000 - 10000; // finish ~10s before next minute
    let postedCount = 0;

    for (let i = 0; i < realPayouts.length; i++) {
      const payout = realPayouts[i];
      const remainingFund = deductFund(payout.amount);
      payout.allFund = remainingFund;
      const amountStr = formatProofAmount(payout.amount);
      const messageText = formatChannelProofPost(payout);

      const sendThisPhoto = async () => {
        const { dateStr, timeStr } = getFormattedDateTime();
        const photoBuffer = await generateProofImage({
          amount: amountStr,
          dateStr,
          timeStr
        });

        await telegram.sendPhoto(
          config.channelUsername,
          { source: photoBuffer, filename: 'payout_proof.jpg' },
          {
            caption: messageText,
            parse_mode: 'HTML',
            reply_markup: getChannelProofButtons(payout.txHash)
          }
        );
      };

      try {
        try {
          await sendThisPhoto();
        } catch (firstErr) {
          const retryMatch = String(firstErr.message || '').match(/retry after (\d+)/i);
          if (retryMatch) {
            const waitSec = parseInt(retryMatch[1], 10) + 1;
            console.warn(`⏳ Telegram rate limit hit, waiting ${waitSec}s before retrying...`);
            await new Promise(res => setTimeout(res, waitSec * 1000));
            await sendThisPhoto();
          } else {
            throw firstErr;
          }
        }

        postedCount++;
        recordStats(payout.amount, 'USDT');
        console.log(`📢 [${i + 1}/${realPayouts.length}] Posted photo proof: ${amountStr} USDT (Tx: ${payout.txHash.slice(0, 10)}...)`);

        // Space remaining posts evenly so all 10-15 proofs finish within ~50s before next cycle
        const remainingGaps = realPayouts.length - 1 - i;
        if (remainingGaps > 0) {
          const elapsed = Date.now() - cycleStartMs;
          const remainingBudget = Math.max(0, cycleWindowMs - elapsed);
          const delayMs = Math.min(25000, Math.max(1500, Math.floor(remainingBudget / remainingGaps)));
          await new Promise(res => setTimeout(res, delayMs));
        }
      } catch (postErr) {
        console.error(`❌ Failed to post proof ${i + 1} to channel:`, postErr.message);
        if (postErr.message.includes('chat not found') || postErr.message.includes('Forbidden')) {
          console.error('👉 Make sure the bot is an Administrator in ' + config.channelUsername + ' with Post Messages permission!');
        }
      }
    }

    return { success: true, count: postedCount };
  } catch (err) {
    console.error('❌ Error during runProofCycle:', err);
    return { success: false, error: err.message };
  } finally {
    isCycleRunning = false;
  }
}

/**
 * Start the Autopilot Scheduler
 */
export function startAutoPilot(telegram) {
  telegramBot = telegram;
  loadConfig();

  if (timer) {
    clearInterval(timer);
    timer = null;
  }

  saveConfig({ enabled: true });
  console.log(`🚀 [AUTOPILOT] Started! Posting ${currentConfig.proofsPerCycle} real proofs every ${currentConfig.intervalMinutes} minute(s).`);

  // Run first cycle shortly after starting (after 5 seconds)
  setTimeout(() => {
    if (currentConfig.enabled && telegramBot) {
      runProofCycle(telegramBot).catch(console.error);
    }
  }, 5000);

  // Set recurring interval
  const intervalMs = Math.max(1, currentConfig.intervalMinutes) * 60 * 1000;
  timer = setInterval(() => {
    if (currentConfig.enabled && telegramBot) {
      runProofCycle(telegramBot).catch(console.error);
    }
  }, intervalMs);
}

/**
 * Stop the Autopilot Scheduler
 */
export function stopAutoPilot() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  saveConfig({ enabled: false });
  console.log('⏸️ [AUTOPILOT] Stopped.');
}

/**
 * Get current Autopilot status
 */
export function getAutoPilotStatus() {
  const cfg = loadConfig();
  return {
    ...cfg,
    isRunning: Boolean(timer) && cfg.enabled
  };
}
