# Die von JavaScript aufgerufenen Methoden der Brücke dürfen nicht umbenannt werden.
-keepclassmembers class de.funkkreis.app.Bridge {
    @android.webkit.JavascriptInterface <methods>;
}
