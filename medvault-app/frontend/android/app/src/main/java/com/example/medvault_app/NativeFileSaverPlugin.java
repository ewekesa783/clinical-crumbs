package com.example.medvault_app;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.IOException;
import java.io.OutputStream;

@CapacitorPlugin(name = "NativeFileSaver")
public class NativeFileSaverPlugin extends Plugin {

    private volatile Uri documentUri;
    private volatile boolean pickerPending;
    private OutputStream outputStream;

    @PluginMethod
    public void createDocument(PluginCall call) {
        if (pickerPending || documentUri != null) {
            call.reject("A library export is already in progress.");
            return;
        }

        String fileName = call.getString("fileName");
        if (fileName == null || fileName.trim().isEmpty()) {
            call.reject("A backup filename is required.");
            return;
        }

        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("application/zip");
        intent.putExtra(Intent.EXTRA_TITLE, fileName);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);

        pickerPending = true;
        getActivity().runOnUiThread(
                () -> startActivityForResult(call, intent, "documentCreated")
        );
    }

    @ActivityCallback
    public void documentCreated(PluginCall call, ActivityResult result) {
        pickerPending = false;

        if (call == null) {
            return;
        }

        if (result.getResultCode() != Activity.RESULT_OK) {
            call.reject("The save operation was cancelled.", "SAVE_CANCELLED");
            return;
        }

        Intent data = result.getData();
        Uri selectedUri = data == null ? null : data.getData();

        if (selectedUri == null) {
            call.reject("Android did not return a destination document.");
            return;
        }

        documentUri = selectedUri;

        JSObject response = new JSObject();
        response.put("uri", selectedUri.toString());
        call.resolve(response);
    }

    @PluginMethod
    public void writeChunk(PluginCall call) {
        Uri target = documentUri;
        if (target == null) {
            call.reject("No backup destination has been selected.");
            return;
        }

        String encoded = call.getString("data");
        if (encoded == null) {
            call.reject("The backup data chunk is missing.");
            return;
        }

        try {
            if (outputStream == null) {
                outputStream = getContext().getContentResolver()
                        .openOutputStream(target, "w");

                if (outputStream == null) {
                    throw new IOException("Android could not open the selected document.");
                }
            }

            byte[] bytes = Base64.decode(encoded, Base64.DEFAULT);
            outputStream.write(bytes);
            call.resolve();
        } catch (Exception exception) {
            discardPartialDocument();
            call.reject("Could not write the backup file.", exception);
        }
    }

    @PluginMethod
    public void finishWrite(PluginCall call) {
        Uri completedUri = documentUri;

        if (completedUri == null || outputStream == null) {
            call.reject("The backup has no written data to finish.");
            return;
        }

        try {
            outputStream.flush();
            outputStream.close();
            outputStream = null;
            documentUri = null;

            JSObject response = new JSObject();
            response.put("saved", true);
            response.put("uri", completedUri.toString());
            call.resolve(response);
        } catch (Exception exception) {
            discardPartialDocument();
            call.reject("Could not finish saving the backup file.", exception);
        }
    }

    @PluginMethod
    public void cancelWrite(PluginCall call) {
        discardPartialDocument();
        call.resolve();
    }

    private void discardPartialDocument() {
        Uri partialUri = documentUri;
        documentUri = null;

        if (outputStream != null) {
            try {
                outputStream.close();
            } catch (IOException ignored) {
                // Continue with cleanup.
            }
            outputStream = null;
        }

        if (partialUri != null) {
            try {
                getContext().getContentResolver().delete(partialUri, null, null);
            } catch (Exception ignored) {
                // Cleanup is best-effort if the document provider refuses deletion.
            }
        }
    }
}
