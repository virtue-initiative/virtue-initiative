package org.virtueinitiative.virtue

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

// CLIENT-034: the sign-in form offers the status's remembered server, and none
// when the status has none.
class RememberedServerTest {
    @Test
    fun readsTheStatusRememberedServer() {
        assertEquals("virtue.example.org", rememberedServer(JSONObject("""{"remembered_server":"virtue.example.org"}""")))
        for (status in listOf("{}", """{"remembered_server":null}""")) {
            assertEquals(status, null, rememberedServer(JSONObject(status)))
        }
    }
}
