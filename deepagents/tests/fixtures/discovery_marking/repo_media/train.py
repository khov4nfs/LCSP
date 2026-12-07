# Training labels have no bearing on generated-output disclosure.
def training_labels(encoder, y, df):
    y_label = encoder.transform(y)
    labels = df["labels"]
    return y_label, labels
