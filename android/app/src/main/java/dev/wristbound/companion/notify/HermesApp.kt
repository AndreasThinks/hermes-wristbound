package dev.wristbound.companion.notify

import android.content.Context
import android.content.Intent
import android.net.Uri
import java.net.URLEncoder

/**
 * The official Hermes Agent app from Nous Research, as somewhere to open a conversation on the
 * phone. It works against the same Hermes, so a chat has the same id in both apps.
 *
 * The link is the one that app uses for its own shortcuts, read from version 1.0.0; it is not a
 * documented interface. Without the app, or if it stops taking the link, callers fall back to
 * Wristbound itself.
 */
object HermesApp {
    const val PACKAGE = "ai.nousresearch.hermes.mobile"
    private const val DEFAULT_PROFILE = "default"

    /**
     * Opens one conversation. The app refuses a link without a profile (its "agent"), so an unknown
     * one is taken to be Hermes' default. The server is left out, because the app names servers by
     * ids only it knows: it then picks its current server, or one that has the profile.
     */
    fun conversationLink(sessionId: String, profile: String?): String =
        "hermesagent://conversation?profile=${encode(profile?.takeIf { it.isNotBlank() } ?: DEFAULT_PROFILE)}&id=${encode(sessionId)}"

    /** The intent for [conversationLink], or null when the app is not installed or does not take it. */
    fun conversation(context: Context, sessionId: String, profile: String?): Intent? =
        Intent(Intent.ACTION_VIEW, Uri.parse(conversationLink(sessionId, profile)))
            // Only ever the official app: another app could claim the same scheme.
            .setPackage(PACKAGE)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            .takeIf { it.resolveActivity(context.packageManager) != null }

    /** Percent-encoding only: the app reads "+" as a plus sign, not a space. */
    private fun encode(value: String) = URLEncoder.encode(value, "UTF-8").replace("+", "%20")
}
