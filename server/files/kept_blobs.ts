/**
 * Written into the library by a restore that carried no files: the hashes that were already on this
 * installation (and the R2 markers the backup added). Cleanup never deletes a blob or remote object named here,
 * because the restored database may not know about it; it is never removed by the app.
 */
export const KEPT_BLOBS = '.kept-blobs.json';
