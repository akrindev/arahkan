#include <errno.h>
#include <stddef.h>
#include <sys/types.h>
#include <sys/acl.h>

int arahkan_macos_runtime_has_no_acl(int fd) {
    acl_t acl = acl_get_fd_np(fd, ACL_TYPE_EXTENDED);
    if (acl == NULL) {
        return errno == ENOENT;
    }
    acl_free(acl);
    return 0;
}
