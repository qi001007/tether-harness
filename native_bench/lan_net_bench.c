#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <bcrypt.h>

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum {
    PINGS = 1000, PING_TIMEOUT_US = 200000,
    NONCE_SIZE = 16, BODY_SIZE = NONCE_SIZE + 4 + 1,
    TAG_SIZE = 32, PACKET_SIZE = BODY_SIZE + TAG_SIZE,
    STREAM_MIB = 64, MIB = 1024 * 1024, STREAM_BYTES = STREAM_MIB * MIB,
    BUFFER_SIZE = 64 * 1024
};

static LONGLONG ticks_per_second;

static LONGLONG ticks(void)
{
    LARGE_INTEGER counter;
    QueryPerformanceCounter(&counter);
    return counter.QuadPart;
}

static double elapsed_ms(LONGLONG start, LONGLONG end)
{
    return (end - start) * 1000.0 / ticks_per_second;
}

static void socket_error(const char *operation)
{
    fprintf(stderr, "%s failed (Winsock %d)\n", operation, WSAGetLastError());
    exit(EXIT_FAILURE);
}

static void crypto_check(NTSTATUS status, const char *operation)
{
    if (status < 0) {
        fprintf(stderr, "%s failed (NTSTATUS 0x%08lx)\n", operation, (unsigned long)status);
        exit(EXIT_FAILURE);
    }
}

static void tag_packet(BCRYPT_ALG_HANDLE algorithm, const char *token,
                       const BYTE *packet, BYTE *tag)
{
    BCRYPT_HASH_HANDLE hash;
    crypto_check(BCryptCreateHash(algorithm, &hash, NULL, 0,
                                  (PUCHAR)token, (ULONG)strlen(token), 0), "BCryptCreateHash");
    crypto_check(BCryptHashData(hash, (PUCHAR)packet, BODY_SIZE, 0), "BCryptHashData");
    crypto_check(BCryptFinishHash(hash, tag, TAG_SIZE, 0), "BCryptFinishHash");
    BCryptDestroyHash(hash);
}

static int valid_tag(BCRYPT_ALG_HANDLE algorithm, const char *token, const BYTE *packet)
{
    BYTE expected[TAG_SIZE];
    unsigned int difference = 0;
    tag_packet(algorithm, token, packet, expected);
    for (size_t i = 0; i < TAG_SIZE; ++i) {
        difference |= expected[i] ^ packet[BODY_SIZE + i];
    }
    return difference == 0;
}

static void bind_socket(SOCKET sock, struct sockaddr_in address)
{
    if (bind(sock, (const struct sockaddr *)&address, sizeof(address)) == SOCKET_ERROR) {
        socket_error("bind");
    }
}

static void ready(SOCKET sock)
{
    struct sockaddr_in address;
    int length = sizeof(address);
    if (getsockname(sock, (struct sockaddr *)&address, &length) == SOCKET_ERROR) {
        socket_error("getsockname");
    }
    printf("ready port=%u\n", (unsigned int)ntohs(address.sin_port));
    fflush(stdout);
}

static void udp_listen(SOCKET sock, struct sockaddr_in address, BCRYPT_ALG_HANDLE algorithm,
                       const char *token)
{
    bind_socket(sock, address);
    ready(sock);
    for (;;) {
        BYTE packet[PACKET_SIZE];
        struct sockaddr_in peer;
        int length = sizeof(peer);
        const int received = recvfrom(sock, (char *)packet, sizeof(packet), 0,
                                      (struct sockaddr *)&peer, &length);
        if (received == SOCKET_ERROR && WSAGetLastError() != WSAEMSGSIZE &&
            WSAGetLastError() != WSAECONNRESET) {
            socket_error("recvfrom");
        }
        if (received != PACKET_SIZE || packet[BODY_SIZE - 1] != 'Q' ||
            !valid_tag(algorithm, token, packet)) {
            continue;
        }
        packet[BODY_SIZE - 1] = 'R';
        tag_packet(algorithm, token, packet, packet + BODY_SIZE);
        if (sendto(sock, (const char *)packet, sizeof(packet), 0,
                   (const struct sockaddr *)&peer, length) == SOCKET_ERROR) {
            socket_error("sendto");
        }
    }
}

static int compare_samples(const void *left, const void *right)
{
    const double a = *(const double *)left;
    const double b = *(const double *)right;
    return (a > b) - (a < b);
}

static int udp_probe(SOCKET sock, BCRYPT_ALG_HANDLE algorithm, const char *token)
{
    BYTE query[PACKET_SIZE];
    crypto_check(BCryptGenRandom(NULL, query, NONCE_SIZE, BCRYPT_USE_SYSTEM_PREFERRED_RNG),
                 "BCryptGenRandom");
    query[BODY_SIZE - 1] = 'Q';
    double samples[PINGS];
    size_t count = 0;
    for (u_long seq = 0; seq < PINGS; ++seq) {
        const u_long wire_seq = htonl(seq);
        memcpy(query + NONCE_SIZE, &wire_seq, sizeof(wire_seq));
        tag_packet(algorithm, token, query, query + BODY_SIZE);
        const LONGLONG start = ticks();
        if (send(sock, (const char *)query, sizeof(query), 0) == SOCKET_ERROR) {
            socket_error("send UDP ping");
        }
        for (;;) {
            const long remaining = PING_TIMEOUT_US - (long)(elapsed_ms(start, ticks()) * 1000);
            if (remaining <= 0) {
                break;
            }
            struct timeval wait = {0, remaining};
            fd_set readable;
            FD_ZERO(&readable);
            FD_SET(sock, &readable);
            const int selected = select(0, &readable, NULL, NULL, &wait);
            if (selected == SOCKET_ERROR) {
                socket_error("select");
            }
            if (selected == 0) {
                break;
            }
            BYTE reply[PACKET_SIZE];
            const int received = recv(sock, (char *)reply, sizeof(reply), 0);
            const LONGLONG received_at = ticks();
            if (received == SOCKET_ERROR && WSAGetLastError() != WSAEMSGSIZE &&
                WSAGetLastError() != WSAECONNRESET) {
                socket_error("recv UDP reply");
            }
            if (received == PACKET_SIZE && reply[BODY_SIZE - 1] == 'R' &&
                memcmp(reply, query, BODY_SIZE - 1) == 0 && valid_tag(algorithm, token, reply)) {
                const double rtt = elapsed_ms(start, received_at);
                if (rtt <= PING_TIMEOUT_US / 1000.0) {
                    samples[count++] = rtt;
                }
                break;
            }
        }
    }
    printf("udp_probe sent=%d received=%zu loss_pct=%.3f timeout_ms=%.3f",
           PINGS, count, 100.0 * (PINGS - count) / PINGS, PING_TIMEOUT_US / 1000.0);
    if (count == 0) {
        puts(" p50_ms=n/a p95_ms=n/a");
        return EXIT_FAILURE;
    }
    qsort(samples, count, sizeof(samples[0]), compare_samples);
    printf(" p50_ms=%.6f p95_ms=%.6f\n",
           samples[(count * 50 + 99) / 100 - 1], samples[(count * 95 + 99) / 100 - 1]);
    return EXIT_SUCCESS;
}

static void tcp_stream(SOCKET sock, int server)
{
    const DWORD timeout_ms = 10000;
    if (setsockopt(sock, SOL_SOCKET, SO_RCVTIMEO, (const char *)&timeout_ms, sizeof(timeout_ms)) ||
        setsockopt(sock, SOL_SOCKET, SO_SNDTIMEO, (const char *)&timeout_ms, sizeof(timeout_ms))) {
        socket_error("setsockopt TCP timeout");
    }
    static char buffer[BUFFER_SIZE];
    const LONGLONG start = ticks();
    int total = 0;
    while (total < STREAM_BYTES) {
        const int remaining = STREAM_BYTES - total;
        const int size = remaining < BUFFER_SIZE ? remaining : BUFFER_SIZE;
        const int moved = server ? recv(sock, buffer, size, 0) : send(sock, buffer, size, 0);
        if (moved == SOCKET_ERROR) {
            socket_error(server ? "recv TCP payload" : "send TCP payload");
        }
        if (moved == 0) {
            fprintf(stderr, "TCP stream ended after %d of %d bytes\n", total, STREAM_BYTES);
            exit(EXIT_FAILURE);
        }
        total += moved;
    }

    if (server) {
        const int end = recv(sock, buffer, 1, 0);
        if (end == SOCKET_ERROR) {
            socket_error("recv TCP EOF");
        }
        if (end != 0) {
            fprintf(stderr, "TCP stream exceeded %d bytes\n", STREAM_BYTES);
            exit(EXIT_FAILURE);
        }
        if (send(sock, "K", 1, 0) != 1) {
            socket_error("send TCP receipt");
        }
    } else {
        if (shutdown(sock, SD_SEND) == SOCKET_ERROR) {
            socket_error("shutdown TCP write");
        }
        const int received = recv(sock, buffer, 1, 0);
        if (received == SOCKET_ERROR) {
            socket_error("recv TCP receipt");
        }
        if (received != 1 || buffer[0] != 'K') {
            fprintf(stderr, "Missing TCP receipt\n");
            exit(EXIT_FAILURE);
        }
    }
    const double ms = elapsed_ms(start, ticks());
    printf("tcp_%s bytes=%d wall_ms=%.6f mib_per_s=%.6f\n",
           server ? "server" : "client", total, ms, STREAM_MIB * 1000.0 / ms);
}

int main(int argc, char **argv)
{
    const char *mode = argc == 4 ? argv[1] : "";
    const int udp = strcmp(mode, "listen") == 0 || strcmp(mode, "probe") == 0;
    const int server = strcmp(mode, "listen") == 0 || strcmp(mode, "tcp-server") == 0;
    const char *token = udp ? getenv("LAN_BENCH_TOKEN") : NULL;
    if ((!udp && !server && strcmp(mode, "tcp-client") != 0) ||
        (udp && (!token || !*token))) {
        fprintf(stderr, "Usage: lan_net_bench {listen|probe|tcp-server|tcp-client} IPv4 port\n"
                        "Set LAN_BENCH_TOKEN for both UDP processes. Use port 0 for a server-assigned port.\n");
        return EXIT_FAILURE;
    }

    char *end;
    const long port = strtol(argv[3], &end, 10);
    struct sockaddr_in address = {0};
    address.sin_family = AF_INET;
    if (end == argv[3] || *end || port < (server ? 0 : 1) || port > 65535 ||
        InetPtonA(AF_INET, argv[2], &address.sin_addr) != 1) {
        fprintf(stderr, "Expected a numeric IPv4 address and valid port\n");
        return EXIT_FAILURE;
    }
    address.sin_port = htons((u_short)port);
    LARGE_INTEGER frequency;
    QueryPerformanceFrequency(&frequency);
    ticks_per_second = frequency.QuadPart;

    WSADATA data;
    const int wsa_status = WSAStartup(MAKEWORD(2, 2), &data);
    if (wsa_status != 0) {
        fprintf(stderr, "WSAStartup failed (Winsock %d)\n", wsa_status);
        return EXIT_FAILURE;
    }
    SOCKET sock = socket(AF_INET, udp ? SOCK_DGRAM : SOCK_STREAM, udp ? IPPROTO_UDP : IPPROTO_TCP);
    if (sock == INVALID_SOCKET) {
        socket_error("socket");
    }
    if (!server && connect(sock, (const struct sockaddr *)&address, sizeof(address)) == SOCKET_ERROR) {
        socket_error("connect");
    }

    int status = EXIT_SUCCESS;
    if (udp) {
        BCRYPT_ALG_HANDLE algorithm;
        crypto_check(BCryptOpenAlgorithmProvider(&algorithm, BCRYPT_SHA256_ALGORITHM, NULL,
                                                 BCRYPT_ALG_HANDLE_HMAC_FLAG),
                     "BCryptOpenAlgorithmProvider");
        if (server) {
            udp_listen(sock, address, algorithm, token);
        } else {
            status = udp_probe(sock, algorithm, token);
        }
        BCryptCloseAlgorithmProvider(algorithm, 0);
    } else if (server) {
        bind_socket(sock, address);
        if (listen(sock, 1) == SOCKET_ERROR) {
            socket_error("listen TCP");
        }
        ready(sock);
        const SOCKET peer = accept(sock, NULL, NULL);
        if (peer == INVALID_SOCKET) {
            socket_error("accept TCP");
        }
        tcp_stream(peer, 1);
        closesocket(peer);
    } else {
        tcp_stream(sock, 0);
    }
    closesocket(sock);
    WSACleanup();
    return status;
}
