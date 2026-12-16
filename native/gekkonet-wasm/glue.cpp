// GekkoNet をブラウザから利用するための C ABI グルー。
//
// 方針:
//  - 上流ソースは一切改変しない。ソケット(ASIO)は GEKKONET_NO_ASIO で除外し、
//    GekkoNetAdapter 経由でパケットを JS 側 Transport に受け渡す。
//  - 1 WASM インスタンス = 1 セッション(= 1 クライアント)。
//    2クライアントは線形メモリごと分離されるため、状態を共有しようがない。
//  - 時刻(steady_clock)と乱数(random_device)は WASI import として JS から与える。
//    仮想時計を渡せば GekkoNet 内部の再送・ヘルスチェックも含めて完全に再現できる。
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <vector>

#include "gekkonet.h"
#include "session/game_session.h"

#define EXPORT(name) extern "C" __attribute__((export_name(#name), used))

extern "C" __attribute__((import_module("env"), import_name("host_send")))
void host_send(const char* data, int length);

// ---------------------------------------------------------------------------
// 観測専用の内部アクセス。
// GekkoNet の公開APIには「確定フレーム」「受信済みフレーム」の取得手段がないため、
// 明示的インスタンス化がアクセス検査を受けない(C++標準 [temp.explicit])ことを使って
// GameSession::_sync を参照する。読み取りにしか使わない。
// ---------------------------------------------------------------------------
template <typename Tag, typename Tag::type Member>
struct Accessor {
    friend typename Tag::type access(Tag) { return Member; }
};
struct SyncTag {
    using type = Gekko::SyncSystem Gekko::GameSession::*;
    friend type access(SyncTag);
};
template struct Accessor<SyncTag, &Gekko::GameSession::_sync>;

namespace {

constexpr int MAX_EVENTS = 512;
constexpr int EVENT_STRIDE = 7;

GekkoSession* g_session = nullptr;
GekkoNetAdapter g_adapter{};
std::vector<GekkoNetResult*> g_inbox;
std::vector<GekkoNetResult*> g_handout;
int32_t g_events[MAX_EVENTS * EVENT_STRIDE];
float g_stats[8];
uint32_t g_input_size = 0;
alignas(8) uint8_t g_scratch[256];
uint8_t g_address = 1;

Gekko::SyncSystem& sync() {
    return static_cast<Gekko::GameSession*>(g_session)->*access(SyncTag{});
}

void adapter_send(GekkoNetAddress*, const char* data, int length) { host_send(data, length); }

GekkoNetResult** adapter_receive(int* length) {
    g_handout.swap(g_inbox);
    g_inbox.clear();
    *length = static_cast<int>(g_handout.size());
    return g_handout.data();
}

void adapter_free(void* ptr) { std::free(ptr); }

int32_t ptr32(const void* p) { return static_cast<int32_t>(reinterpret_cast<uintptr_t>(p)); }

}  // namespace

EXPORT(glue_create)
int glue_create(int num_players, int local_player, int max_window, int window, int input_size,
                int state_size, int desync_detection) {
    if (g_session || num_players < 2 || input_size <= 0 || input_size > 64) return 0;
    if (!gekko_create(&g_session, GekkoGameSession)) return 0;

    GekkoConfig config{};
    config.num_players = static_cast<unsigned char>(num_players);
    config.max_spectators = 0;
    config.max_input_prediction_window = static_cast<unsigned char>(max_window);
    config.input_size = static_cast<unsigned int>(input_size);
    config.state_size = static_cast<unsigned int>(state_size);
    config.limited_saving = false;
    config.desync_detection = desync_detection != 0;
    g_input_size = config.input_size;

    gekko_start(g_session, &config);
    g_adapter = {adapter_send, adapter_receive, adapter_free};
    gekko_net_adapter_set(g_session, &g_adapter);

    GekkoNetAddress addr{&g_address, 1};
    for (int i = 0; i < num_players; i++) {
        const int handle = i == local_player
            ? gekko_add_actor(g_session, GekkoLocalPlayer, nullptr)
            : gekko_add_actor(g_session, GekkoRemotePlayer, &addr);
        if (handle != i) return 0;
    }
    gekko_set_input_prediction_window(g_session, static_cast<unsigned char>(window));
    return 1;
}

EXPORT(glue_scratch) uint8_t* glue_scratch() { return g_scratch; }

// 受信データ用の領域を確保し、JS が書き込んだ後 glue_recv_commit で受信箱へ入れる。
EXPORT(glue_recv_alloc) void* glue_recv_alloc(int length) { return std::malloc(length); }

EXPORT(glue_recv_commit)
void glue_recv_commit(void* data, int length) {
    auto* result = static_cast<GekkoNetResult*>(std::malloc(sizeof(GekkoNetResult)));
    result->addr.data = std::malloc(1);
    *static_cast<uint8_t*>(result->addr.data) = g_address;
    result->addr.size = 1;
    result->data = data;
    result->data_len = static_cast<unsigned int>(length);
    g_inbox.push_back(result);
}

EXPORT(glue_add_local_input)
void glue_add_local_input(int player) { gekko_add_local_input(g_session, player, g_scratch); }

EXPORT(glue_network_poll) void glue_network_poll() { gekko_network_poll(g_session); }

EXPORT(glue_events) int32_t* glue_events() { return g_events; }

// 戻り値はイベント数。レイアウト: [type, frame, flag, dataPtr, length, checksumPtr, stateLenPtr]
EXPORT(glue_update)
int glue_update() {
    int count = 0;
    GekkoGameEvent** events = gekko_update_session(g_session, &count);
    if (count > MAX_EVENTS) return -1;
    for (int i = 0; i < count; i++) {
        const GekkoGameEvent* ev = events[i];
        int32_t* out = g_events + i * EVENT_STRIDE;
        std::memset(out, 0, sizeof(int32_t) * EVENT_STRIDE);
        out[0] = ev->type;
        switch (ev->type) {
        case GekkoAdvanceEvent:
            out[1] = ev->data.adv.frame;
            out[2] = ev->data.adv.rolling_back ? 1 : 0;
            out[3] = ptr32(ev->data.adv.inputs);
            out[4] = static_cast<int32_t>(ev->data.adv.input_len);
            break;
        case GekkoSaveEvent:
            out[1] = ev->data.save.frame;
            out[3] = ptr32(ev->data.save.state);
            out[5] = ptr32(ev->data.save.checksum);
            out[6] = ptr32(ev->data.save.state_len);
            break;
        case GekkoLoadEvent:
            out[1] = ev->data.load.frame;
            out[3] = ptr32(ev->data.load.state);
            out[4] = static_cast<int32_t>(ev->data.load.state_len);
            break;
        default:
            break;
        }
    }
    return count;
}

// レイアウト: [type, handle|frame, a, b]
EXPORT(glue_session_events)
int glue_session_events() {
    int count = 0;
    GekkoSessionEvent** events = gekko_session_events(g_session, &count);
    if (count > MAX_EVENTS) count = MAX_EVENTS;
    for (int i = 0; i < count; i++) {
        const GekkoSessionEvent* ev = events[i];
        int32_t* out = g_events + i * EVENT_STRIDE;
        std::memset(out, 0, sizeof(int32_t) * EVENT_STRIDE);
        out[0] = ev->type;
        if (ev->type == GekkoDesyncDetected) {
            out[1] = ev->data.desynced.frame;
            out[2] = static_cast<int32_t>(ev->data.desynced.local_checksum);
            out[3] = static_cast<int32_t>(ev->data.desynced.remote_checksum);
        } else if (ev->type != GekkoSessionStarted) {
            out[1] = ev->data.connected.handle;
        }
    }
    return count;
}

EXPORT(glue_set_prediction_window)
void glue_set_prediction_window(int window) {
    gekko_set_input_prediction_window(g_session, static_cast<unsigned char>(window));
}

EXPORT(glue_set_local_delay)
void glue_set_local_delay(int player, int delay) {
    gekko_set_local_delay(g_session, player, static_cast<unsigned char>(delay));
}

EXPORT(glue_set_disconnect_timeout)
void glue_set_disconnect_timeout(int ms) { gekko_set_disconnect_timeout(g_session, static_cast<unsigned int>(ms)); }

EXPORT(glue_frames_ahead) float glue_frames_ahead() { return gekko_frames_ahead(g_session); }

EXPORT(glue_stats)
float* glue_stats(int player) {
    GekkoNetworkStats net{};
    GekkoRollbackStats rb{};
    gekko_network_stats(g_session, player, &net);
    gekko_rollback_stats(g_session, &rb);
    g_stats[0] = net.avg_ping;
    g_stats[1] = net.jitter;
    g_stats[2] = net.kb_sent;
    g_stats[3] = net.kb_received;
    g_stats[4] = static_cast<float>(rb.total_count);
    g_stats[5] = static_cast<float>(rb.last_frames);
    g_stats[6] = static_cast<float>(rb.max_frames);
    g_stats[7] = static_cast<float>(rb.total_stalls);
    return g_stats;
}

EXPORT(glue_current_frame) int glue_current_frame() { return sync().GetCurrentFrame(); }
EXPORT(glue_last_received) int glue_last_received(int player) { return sync().GetLastReceivedFrom(player); }
EXPORT(glue_confirmed) int glue_confirmed() { return sync().GetMinReceivedFrame(); }

// 受信済み(確定)入力を scratch へコピーする。保持範囲外なら 0 を返す。
EXPORT(glue_read_input)
int glue_read_input(int player, int frame) {
    auto buffer = std::make_unique<uint8_t[]>(g_input_size);
    if (!sync().GetLocalInput(player, buffer, frame)) return 0;
    std::memcpy(g_scratch, buffer.get(), g_input_size);
    return 1;
}

EXPORT(glue_disconnect)
void glue_disconnect(int player) { gekko_disconnect_actor(g_session, player); }

EXPORT(glue_destroy)
void glue_destroy() { gekko_destroy(&g_session); }
