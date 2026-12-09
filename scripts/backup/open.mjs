/**
 * Open a downloaded backup on your own computer:
 *   node scripts/backup/open.mjs <file.ppbk> <result.tar.gz>
 * The backup password is read from the BACKUP_PASSPHRASE environment variable.
 */
import { decryptFile } from './lib.mjs';

const [from, to] = process.argv.slice(2);
const passphrase = process.env.BACKUP_PASSPHRASE?.trim();
if (!from || !to || !passphrase) {
  console.error('Usage: set BACKUP_PASSPHRASE, then: node scripts/backup/open.mjs <file.ppbk> <result.tar.gz>');
  process.exitCode = 1;
} else {
  try {
    await decryptFile(from, to, passphrase);
    console.log(`Opened: ${to}`);
  } catch {
    console.error('Could not open the file. Check the password and that the download is complete.');
    process.exitCode = 1;
  }
}
