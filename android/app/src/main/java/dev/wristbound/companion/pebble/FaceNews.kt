package dev.wristbound.companion.pebble

/**
 * What the Little world watch face shows besides the pet: how many chats have unread replies,
 * and the latest news, which is a question Hermes is waiting on ([approval]) when there is one,
 * otherwise the latest reply or failure.
 */
data class FaceNews(
    val unread: Int = 0,
    val title: String = "",
    val text: String = "",
    val approval: Boolean = false,
    val audio: Boolean = false,
    val failed: Boolean = false,
) {
    companion object {
        /** A waiting question outranks the latest reply: it is what the user has to act on. */
        fun of(unread: Int, latest: FaceNews?, question: Pair<String, String>?): FaceNews = when {
            question != null -> FaceNews(unread, question.first, question.second, approval = true)
            latest != null -> latest.copy(unread = unread)
            else -> FaceNews(unread)
        }
    }
}
