/* Executed directly by OCI as the unprivileged initial process. The only
 * non-stdio descriptor it may observe is the one this probe opens itself. */
#include <dirent.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>
int main(void) {
    DIR *dir = opendir("/proc/self/fd");
    if (!dir) { perror("opendir fd"); return 2; }
    int mine = dirfd(dir);
    int fail = 0;
    struct dirent *entry;
    for (;;) {
        errno = 0;
        entry = readdir(dir);
        if (!entry) { if (errno) fail = 1; break; }
        char *end;
        long fd = strtol(entry->d_name, &end, 10);
        if (end == entry->d_name || *end) continue;
        if (fd > 2 && fd != mine) {
            fprintf(stderr, "unexpected inherited FD %ld\n", fd);
            fail = 1;
        }
    }
    if (closedir(dir)) fail = 1;
    if (fail) return 3;
    puts("OCI initial process: no inherited descriptor beyond stdio");
    return 0;
}
