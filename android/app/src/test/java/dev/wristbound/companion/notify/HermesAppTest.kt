package dev.wristbound.companion.notify

import org.junit.Assert.assertEquals
import org.junit.Test

class HermesAppTest {
    @Test fun linkNamesTheProfileAndTheConversation() {
        assertEquals("hermesagent://conversation?profile=work&id=20261228_153000_ab12cd", HermesApp.conversationLink("20261228_153000_ab12cd", "work"))
    }

    @Test fun anUnknownProfileIsTheDefaultOne() {
        assertEquals("hermesagent://conversation?profile=default&id=s1", HermesApp.conversationLink("s1", null))
        assertEquals("hermesagent://conversation?profile=default&id=s1", HermesApp.conversationLink("s1", " "))
    }

    @Test fun valuesCannotAddOtherParameters() {
        assertEquals("hermesagent://conversation?profile=a%20b&id=s%26send%3D1%2Bx", HermesApp.conversationLink("s&send=1+x", "a b"))
    }
}
