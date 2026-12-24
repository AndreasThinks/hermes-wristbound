package dev.wristbound.companion.notify

import org.junit.Assert.*
import org.junit.Test

class ReplyNoticeTest {
    @Test fun audioPreviewIsBrandedAndAvailabilityComesBeforeReplyText() {
        val n = ReplyNotice.create("s", "m", "Weather", "**Sunny** MEDIA:/secret/voice.ogg [audio]", false, true)
        assertEquals("Wristbound · Weather", n.title)
        assertEquals("Audio reply available\nSunny", n.body)
        assertEquals("Wristbound", n.sender)
        assertEquals(listOf("Reply", "Open in Wristbound", "Play on watch", "Play on phone speaker"), n.actions.map { it.label })
        assertTrue(n.actions.all { !it.showsUserInterface })
        assertEquals(listOf(true, false, false, false), n.actions.map { it.textInput })
    }

    @Test fun privateAudioHidesConversationAndReplyButKeepsAvailability() {
        val hidden = ReplyNotice.create("s", "m", "Secret title", "secret text", true, true)
        assertEquals("Wristbound", hidden.title)
        assertEquals("Audio reply available", hidden.body)
        assertEquals("Wristbound", hidden.sender)
        assertEquals(listOf("Reply", "Open in Wristbound", "Play on watch", "Play on phone speaker"), hidden.actions.map { it.label })
    }

    @Test fun textOnlyPreviewDoesNotAdvertiseAudioOrOfferPlayback() {
        val n = ReplyNotice.create("s", "m", "Chat", "Hello", false, false)
        assertEquals("Wristbound · Chat", n.title)
        assertEquals("Hello", n.body)
        assertEquals(listOf("Reply", "Open in Wristbound"), n.actions.map { it.label })
        assertEquals("New reply", ReplyNotice.create("s", "m", "Secret", "hidden", true, false).body)
    }

    @Test fun emptyAndMediaOnlyAudioRepliesStillHaveClearAvailability() {
        for (text in listOf("", "   ", "MEDIA:/secret/voice.ogg [audio]")) {
            val n = ReplyNotice.create("s", "m", "", text, false, true)
            assertEquals("Wristbound", n.title)
            assertEquals("Audio reply available", n.body)
        }
        assertEquals("New reply", ReplyNotice.create("s", "m", "", "", false, false).body)
    }

    @Test fun blankOrAlreadyBrandedConversationDoesNotDuplicateBrand() {
        for (title in listOf("", "   ", "Wristbound")) {
            assertEquals("Wristbound", ReplyNotice.create("s", "m", title, "reply", false, true).title)
        }
    }

    @Test fun lateAudioKeepsNotificationIdentityAndConversationGrouping() {
        val text = ReplyNotice.create("s", "m", "Chat", "Hello", false, false)
        val audio = ReplyNotice.create("s", "m", "Chat", "Hello", false, true)
        assertEquals(text.key, audio.key)
        assertEquals(text.title, audio.title)
        assertEquals(text.sender, audio.sender)
        assertEquals("Audio reply available\nHello", audio.body)
    }

    @Test fun identitiesIncludeSessionAndActionWithoutConcatenationCollisions() {
        val a = ReplyNotice.create("ab", "c", "", "", false, true)
        val b = ReplyNotice.create("a", "bc", "", "", false, true)
        assertNotEquals(a.key, b.key)
        assertEquals(a.actions.size, a.actions.map { it.identity(a.key) }.toSet().size)
    }

    @Test fun replyIsLeftOutWhereHermesWouldRefuseIt() {
        val n = ReplyNotice.create("s", "m", "Telegram chat", "Hello", false, true, canReply = false)
        assertEquals(listOf("Open in Wristbound", "Play on watch", "Play on phone speaker"), n.actions.map { it.label })
        assertTrue(n.actions.none { it.textInput })
    }

    @Test fun headphonesComeFirstAmongPlaybackWhileConnected() {
        val n = ReplyNotice.create("s", "m", "Chat", "Hello", false, true, headphones = true)
        assertEquals(listOf("Reply", "Open in Wristbound", "Play on headphones", "Play on watch", "Play on phone speaker"),
            n.actions.map { it.label })
        assertEquals(listOf("Reply", "Open in Wristbound"),
            ReplyNotice.create("s", "m", "Chat", "Hello", false, false, headphones = true).actions.map { it.label })
    }

    @Test fun keyForMatchesTheNotificationTag() {
        assertEquals(ReplyNotice.create("s", "m", "", "", false, false).key, ReplyNotice.keyFor("s", "m"))
    }
}
